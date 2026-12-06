import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.js';
import type { AgentConfig } from './config.js';
import { AgentError } from './types.js';

/**
 * Configurações gerenciadas pelo painel (não por arquivo).
 * Alvos, integrações (BrowserStack, IA, OTP, Azure Boards, Teams), massa, segurança, custos e usuários
 * ficam no banco, versionados e auditados. Segredos são cifrados com AES-256-GCM; a chave fica fora do
 * banco (variável AGENTE_CHAVE ou Key Vault). O arquivo agente.yaml só diz onde está o banco.
 */

export const SECTIONS = ['alvos', 'integracoes', 'ia', 'seguranca', 'otp', 'massa', 'jornadas', 'custos', 'limites', 'usuarios', 'azureBoards', 'teams', 'codigo'] as const;
export type Section = (typeof SECTIONS)[number];

export interface BrowserStackIntegration {
  user: string; key: string;
  /** Versão exata do Appium no App Automate (ex.: 2.19.0, 3.9.0). */
  appiumVersion?: string;
  /** Evidências no BrowserStack. Log do Appium fica desligado por padrão (não é mascarável). */
  depuracao?: { video?: boolean; appiumLogs?: boolean; deviceLogs?: boolean; networkLogs?: boolean };
  idleTimeout?: number;
}
export interface Integrations { browserstack?: BrowserStackIntegration }

/** O que fica no banco: as partes do AgentConfig que se gerenciam pelo painel. */
export interface ManagedSettings {
  alvos?: AgentConfig['alvos'];
  integracoes?: Integrations;
  ia?: AgentConfig['ia'];
  seguranca?: AgentConfig['seguranca'];
  otp?: AgentConfig['otp'];
  massa?: AgentConfig['massa'];
  jornadas?: AgentConfig['jornadas'];
  custos?: AgentConfig['custos'];
  limites?: AgentConfig['limites'];
  usuarios?: AgentConfig['painel']['usuarios'];
  azureBoards?: AgentConfig['azureBoards'];
  teams?: AgentConfig['teams'];
  codigo?: AgentConfig['codigo'];
}

export interface SettingsDoc {
  versao: number;
  atualizadoEm: number;
  por: string;
  secao?: string;
  dados: ManagedSettings;
}

/** Caminhos de segredos. `*` = qualquer chave do objeto; `[]` = cada item da lista. */
const SECRET_PATHS = [
  'integracoes.browserstack.key',
  'ia.anthropic.apiKey',
  'ia.local.apiKey',
  'azureBoards.pat',
  'teams.webhook',
  'codigo.token',
  'massa.*',
  'usuarios[].token',
  'alvos.*.appium.browserstack.key',
  'alvos.*.playwright.browserstack.key',
];

const ENC = 'enc:v1:';
const MASK = '••••';

export function isMasked(v: unknown): boolean {
  return typeof v === 'string' && v.startsWith(MASK);
}

export function maskValue(v: string): string {
  if (!v) return '';
  if (v.startsWith('sha256:')) return `${MASK}${v.slice(-4)}`;
  return v.length <= 6 ? MASK : `${MASK}${v.slice(-4)}`;
}

export function hashToken(t: string): string {
  return `sha256:${createHash('sha256').update(t).digest('hex')}`;
}

export function tokenMatches(stored: string, given: string): boolean {
  if (!stored.startsWith('sha256:')) return stored === given;
  const a = Buffer.from(stored), b = Buffer.from(hashToken(given));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Aplica fn a cada folha de segredo do objeto (muta uma cópia). */
function walkSecrets(obj: Record<string, unknown>, fn: (v: string, path: string) => string): void {
  for (const p of SECRET_PATHS) {
    const parts = p.split('.');
    const rec = (node: unknown, i: number, trail: string) => {
      if (node === null || typeof node !== 'object') return;
      const key = parts[i];
      const isLast = i === parts.length - 1;
      const listKey = key.endsWith('[]') ? key.slice(0, -2) : null;
      const n = node as Record<string, unknown>;
      if (listKey) {
        const arr = n[listKey];
        if (!Array.isArray(arr)) return;
        arr.forEach((item, idx) => rec(item, i + 1, `${trail}${listKey}[${idx}].`));
        return;
      }
      const keys = key === '*' ? Object.keys(n) : [key];
      for (const k of keys) {
        if (isLast) {
          if (typeof n[k] === 'string' && n[k]) n[k] = fn(n[k] as string, `${trail}${k}`);
        } else rec(n[k], i + 1, `${trail}${k}.`);
      }
    };
    rec(obj, 0, '');
  }
}

export class SettingsStore {
  private key: Buffer | null;
  constructor(private db: Db, secret?: string) {
    const s = secret ?? process.env.AGENTE_CHAVE;
    this.key = s ? createHash('sha256').update(s).digest() : null;
  }

  get canStoreSecrets() { return !!this.key; }

  private encrypt(v: string): string {
    if (v.startsWith(ENC) || v.startsWith('sha256:') || v.startsWith('kv://') || /^\$\{\w+\}$/.test(v)) return v;
    if (!this.key) throw new AgentError('CHAVE', 'Defina AGENTE_CHAVE (ou chaveCriptografia no agente.yaml) para guardar segredos no banco.');
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([c.update(v, 'utf8'), c.final()]);
    return `${ENC}${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${data.toString('base64')}`;
  }

  private decrypt(v: string): string {
    if (!v.startsWith(ENC)) return v;
    if (!this.key) throw new AgentError('CHAVE', 'Há segredos cifrados no banco e AGENTE_CHAVE não foi definida.');
    const [iv, tag, data] = v.slice(ENC.length).split(':').map((x) => Buffer.from(x, 'base64'));
    const d = createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf8');
  }

  async current(): Promise<SettingsDoc | undefined> {
    return this.db.get<SettingsDoc>('settings', 'atual');
  }

  /** Configuração em claro, para o agente usar. Nunca sai pela API. */
  async load(): Promise<ManagedSettings> {
    const doc = await this.current();
    if (!doc) return {};
    const out = structuredClone(doc.dados) as Record<string, unknown>;
    walkSecrets(out, (v, path) => (path.endsWith('token') ? v : this.decrypt(v)));
    return out as ManagedSettings;
  }

  /** Configuração para a tela: segredos viram ••••1234. */
  async masked(): Promise<SettingsDoc | { versao: 0; dados: ManagedSettings }> {
    const doc = await this.current();
    if (!doc) return { versao: 0, dados: {} };
    const out = structuredClone(doc) as SettingsDoc;
    walkSecrets(out.dados as Record<string, unknown>, (v) => (v.startsWith(ENC) ? maskValue(this.decrypt(v)) : maskValue(v)));
    return out;
  }

  /**
   * Salva uma seção. Valores que chegam mascarados (••••1234) mantêm o segredo atual;
   * segredos novos são cifrados; tokens de usuário viram hash.
   */
  async saveSection(section: Section, value: unknown, by: string): Promise<SettingsDoc> {
    if (!SECTIONS.includes(section)) throw new AgentError('SECAO', `Seção desconhecida: ${section}`);
    const doc = (await this.current()) ?? { versao: 0, atualizadoEm: 0, por: '', dados: {} };
    const prev = structuredClone(doc.dados) as Record<string, unknown>;
    const next = structuredClone(doc.dados) as Record<string, unknown>;
    next[section] = structuredClone(value);
    // mantém segredos que vieram mascarados
    const prevSecrets = new Map<string, string>();
    walkSecrets(prev, (v, path) => { prevSecrets.set(path, v); return v; });
    walkSecrets(next, (v, path) => {
      if (isMasked(v)) {
        // itens de lista (usuários) são achados pelo nome: reordenar não troca tokens
        const keep = matchByIdentity(prev, next, path) ?? (/\[\d+\]/.test(path) ? undefined : prevSecrets.get(path));
        if (!keep) throw new AgentError('SEGREDO', `Segredo ${path} veio mascarado mas não existe valor anterior`);
        return keep;
      }
      if (/usuarios\[\d+\]\.token$/.test(path)) return v.startsWith('sha256:') ? v : hashToken(v);
      return this.encrypt(v);
    });
    const saved: SettingsDoc = { versao: doc.versao + 1, atualizadoEm: Date.now(), por: by, secao: section, dados: next as ManagedSettings };
    await this.db.put('settings', 'atual', saved);
    await this.db.put('settings_hist', String(saved.versao).padStart(6, '0'), { ...(await this.maskedDoc(saved)) });
    return saved;
  }

  private async maskedDoc(doc: SettingsDoc): Promise<SettingsDoc> {
    const out = structuredClone(doc);
    walkSecrets(out.dados as Record<string, unknown>, (v) => (v.startsWith(ENC) ? maskValue(this.decrypt(v)) : maskValue(v)));
    return out;
  }

  async history(): Promise<SettingsDoc[]> {
    return (await this.db.list<SettingsDoc>('settings_hist')).sort((a, b) => b.versao - a.versao);
  }

  /** Primeira subida: leva para o banco o que estiver no agente.yaml (migração do arquivo para o painel). */
  async seedFrom(cfg: AgentConfig, by = 'migração do agente.yaml'): Promise<boolean> {
    if (await this.current()) return false;
    const map: [Section, unknown][] = [
      ['alvos', cfg.alvos], ['integracoes', cfg.integracoes], ['ia', cfg.ia], ['seguranca', cfg.seguranca], ['otp', cfg.otp], ['massa', cfg.massa],
      ['jornadas', cfg.jornadas], ['custos', cfg.custos], ['limites', cfg.limites], ['usuarios', cfg.painel.usuarios],
      ['azureBoards', cfg.azureBoards], ['teams', cfg.teams],
    ];
    for (const [s, v] of map) if (v !== undefined) await this.saveSection(s, v, by);
    return true;
  }
}

/** Usuário renomeado ou reordenado: procura o segredo anterior do mesmo item pelo nome. */
function matchByIdentity(prev: Record<string, unknown>, next: Record<string, unknown>, path: string): string | undefined {
  const m = path.match(/^usuarios\[(\d+)\]\.token$/);
  if (!m) return undefined;
  const u = (next.usuarios as { nome: string }[])[Number(m[1])];
  return (prev.usuarios as { nome: string; token: string }[] | undefined)?.find((x) => x.nome === u.nome)?.token;
}

/** Junta a configuração do arquivo (só infraestrutura) com a do banco (gerenciada pelo painel). */
export function applySettings(base: AgentConfig, s: ManagedSettings): AgentConfig {
  const cfg = structuredClone(base);
  if (s.alvos) cfg.alvos = s.alvos;
  if (s.integracoes) cfg.integracoes = s.integracoes;
  if (s.ia) cfg.ia = { ...cfg.ia, ...s.ia, teto: { ...cfg.ia.teto, ...s.ia.teto } };
  if (s.seguranca) cfg.seguranca = s.seguranca;
  if (s.otp) cfg.otp = s.otp;
  if (s.massa) cfg.massa = s.massa;
  if (s.jornadas?.length) cfg.jornadas = s.jornadas;
  if (s.custos) cfg.custos = { ...cfg.custos, ...s.custos, devices: { ...cfg.custos.devices, ...s.custos.devices } };
  if (s.limites) cfg.limites = { ...cfg.limites, ...s.limites };
  if (s.usuarios) cfg.painel = { ...cfg.painel, usuarios: s.usuarios };
  if (s.azureBoards) cfg.azureBoards = s.azureBoards;
  if (s.codigo) cfg.codigo = s.codigo;
  if (s.teams) cfg.teams = s.teams;
  // Credenciais do BrowserStack ficam em um lugar só: os alvos herdam da integração
  const bs = cfg.integracoes?.browserstack;
  if (bs) {
    for (const t of Object.values(cfg.alvos)) {
      // opções comuns (versão do Appium, evidências) também vêm da integração; o alvo pode sobrescrever
      const comum = {
        ...(bs.appiumVersion ? { appiumVersion: bs.appiumVersion } : {}),
        ...bs.depuracao,
        ...(bs.idleTimeout ? { idleTimeout: bs.idleTimeout } : {}),
      };
      if (t.appium?.browserstack) t.appium.browserstack = { ...comum, ...t.appium.browserstack, user: t.appium.browserstack.user || bs.user, key: t.appium.browserstack.key || bs.key };
      if (t.playwright?.browserstack) { const { appiumVersion: _a, appiumLogs: _b, deviceLogs: _c, idleTimeout: _d, ...web } = comum as Record<string, unknown>; t.playwright.browserstack = { ...web, ...t.playwright.browserstack, user: t.playwright.browserstack.user || bs.user, key: t.playwright.browserstack.key || bs.key }; }
    }
  }
  return cfg;
}
