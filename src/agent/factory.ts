import { EventEmitter } from 'node:events';
import { type AgentConfig, resolveDeep } from '../core/config.js';
import { type Db, openDb } from '../core/db.js';
import { AgentError } from '../core/types.js';
import { applySettings, SettingsStore } from '../core/settings.js';
import { normalizeJourney } from '../core/journeys.js';
import { AppiumDriver } from '../drivers/appium.js';
import type { Driver } from '../drivers/driver.js';
import { PlaywrightDriver } from '../drivers/playwright.js';
import { AiGateway, AnthropicProvider, DEFAULT_ROUTES, OpenAiCompatProvider, type AiTask, type Provider } from '../ai/gateway.js';
import { Ledger } from '../costs/ledger.js';
import { MapStore } from '../map/store.js';
import { createOtpProvider } from '../otp/providers.js';
import { DEFAULT_SAFETY, SafetyPolicy } from '../safety/policy.js';
import { Session } from './session.js';

/**
 * Monta as peças do agente. A configuração efetiva = infraestrutura do agente.yaml + o que foi
 * gerenciado no painel (banco). Mudou no painel → `reload()` refaz IA, segurança e drivers afetados.
 */
export class AgentContext {
  readonly db: Db;
  readonly store: MapStore;
  readonly ledger: Ledger;
  readonly settings: SettingsStore;
  readonly events = new EventEmitter();
  config: AgentConfig;
  gateway?: AiGateway;
  safety!: SafetyPolicy;
  private drivers = new Map<string, { driver: Driver; fingerprint: string }>();
  private fixedDrivers = new Map<string, Driver>();

  constructor(private base: AgentConfig, private opts: { db?: Db; providers?: Record<string, Provider>; drivers?: Record<string, Driver> } = {}) {
    this.db = opts.db ?? openDb(base.banco);
    this.store = new MapStore(this.db);
    this.ledger = new Ledger(this.db);
    this.settings = new SettingsStore(this.db, base.chaveCriptografia);
    this.events.setMaxListeners(100);
    this.config = { ...base, jornadas: base.jornadas.map(normalizeJourney) };
    for (const [k, d] of Object.entries(opts.drivers ?? {})) this.fixedDrivers.set(k, d);
    this.rebuild();
  }

  /** Primeira subida leva o agente.yaml para o banco; depois disso o banco manda. */
  async init(): Promise<this> {
    await this.settings.seedFrom(this.base);
    await this.reload();
    return this;
  }

  async reload(): Promise<void> {
    const managed = resolveDeep(await this.settings.load());
    this.config = applySettings(this.base, managed);
    this.config.jornadas = this.config.jornadas.map(normalizeJourney);
    this.rebuild();
    // driver cujo alvo mudou (outro device, outra chave, outro app) é recriado na próxima sessão
    for (const [target, entry] of this.drivers) {
      if (JSON.stringify(this.config.alvos[target] ?? null) !== entry.fingerprint) {
        await entry.driver.stop().catch(() => {});
        this.drivers.delete(target);
      }
    }
    this.events.emit('evento', { tipo: 'config.recarregada' });
  }

  private rebuild() {
    const config = this.config;
    const providers: Record<string, Provider> = { ...this.opts.providers };
    if (!providers.anthropic && config.ia.anthropic?.apiKey) providers.anthropic = new AnthropicProvider({ baseUrl: config.ia.anthropic.baseUrl, apiKey: config.ia.anthropic.apiKey, authHeader: config.ia.anthropic.authHeader });
    if (!providers.local && config.ia.local?.baseUrl) providers.local = new OpenAiCompatProvider(config.ia.local.baseUrl, config.ia.local.modelo, config.ia.local.apiKey);
    this.gateway = Object.keys(providers).length
      ? new AiGateway(this.db, this.ledger, providers, { ...DEFAULT_ROUTES, ...config.ia.rotas } as Record<AiTask, typeof DEFAULT_ROUTES.planejar>, config.ia.teto, config.ia.precos)
      : undefined;
    if (this.gateway) this.gateway.allowImages = !!config.ia.permitirImagens;
    this.safety = new SafetyPolicy({
      ...DEFAULT_SAFETY,
      allowedFlows: config.seguranca.fluxosLiberados ?? [],
      ...(config.seguranca.appsPermitidos?.length ? { allowedApps: config.seguranca.appsPermitidos.map((r) => new RegExp(r, 'i')) } : {}),
      ...(config.seguranca.marcasProducao?.length ? { productionMarkers: config.seguranca.marcasProducao.map((r) => new RegExp(r, 'i')) } : {}),
      ...(config.seguranca.acoesBloqueadasExtras ? { blockedLabels: new RegExp(`${DEFAULT_SAFETY.blockedLabels.source}|${config.seguranca.acoesBloqueadasExtras}`, 'i') } : {}),
    });
  }

  driver(target: string): Driver {
    if (this.fixedDrivers.has(target)) return this.fixedDrivers.get(target)!;
    if (this.drivers.has(target)) return this.drivers.get(target)!.driver;
    const t = this.config.alvos[target];
    if (!t) throw new AgentError('ALVO', `Alvo "${target}" não está configurado. Cadastre em Configurações › Alvos. Alvos: ${Object.keys(this.config.alvos).join(', ') || '(nenhum)'}`);
    const bsCreds = t.appium?.browserstack ?? t.playwright?.browserstack;
    if (bsCreds && (!bsCreds.user || !bsCreds.key)) throw new AgentError('BROWSERSTACK', 'Credenciais do BrowserStack não configuradas. Cadastre em Configurações › Integrações.');
    const d = t.tipo === 'playwright' ? new PlaywrightDriver({ ...t.playwright!, target }) : new AppiumDriver({ ...t.appium!, target });
    this.drivers.set(target, { driver: d, fingerprint: JSON.stringify(t) });
    return d;
  }

  async session(target: string): Promise<Session> {
    const driver = this.driver(target);
    await driver.start();
    return new Session({
      config: this.config, db: this.db, store: this.store, ledger: this.ledger, driver, gateway: this.gateway,
      safety: this.safety, otp: this.config.otp ? createOtpProvider(this.config.otp) : undefined, events: this.events,
    });
  }

  async close() {
    for (const e of this.drivers.values()) await e.driver.stop().catch(() => {});
    for (const d of this.fixedDrivers.values()) await d.stop().catch(() => {});
    this.drivers.clear();
    await this.db.close();
  }
}
