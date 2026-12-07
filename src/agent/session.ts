import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Db } from '../core/db.js';
import { type AgentConfig, journeyFor } from '../core/config.js';
import { AgentError, type Action, type Platform, type RunResult, type Snapshot, type StepRecord } from '../core/types.js';
import type { Driver } from '../drivers/driver.js';
import { type AiGateway, BudgetExceeded, parseJson } from '../ai/gateway.js';
import { Ledger, ratePerMinute } from '../costs/ledger.js';
import { mergeSnapshots, normalize } from '../perception/normalize.js';
import { checkTransient } from '../perception/transient.js';
import { describeSnapshot, Recognizer } from '../perception/recognizer.js';
import { dhash } from '../perception/phash.js';
import { type MapStore, type Screen, type ScreenElement, slug } from '../map/store.js';
import { reconcile } from '../knowledge/csv.js';
import { type SafetyContext, SafetyPolicy } from '../safety/policy.js';
import type { OtpProvider } from '../otp/providers.js';
import { safeLog } from '../ai/mask.js';
import { probableCause } from './rca.js';

/**
 * Sessão do agente: junta driver, percepção, mapa, IA, segurança e custos.
 * Crawler, executor e exploração usam só esta API.
 */

export interface SessionDeps {
  config: AgentConfig;
  db: Db;
  store: MapStore;
  ledger: Ledger;
  driver: Driver;
  gateway?: AiGateway;
  safety: SafetyPolicy;
  otp?: OtpProvider;
  events?: EventEmitter;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Session {
  readonly recognizer: Recognizer;
  readonly events: EventEmitter;
  private envChecked = false;
  /** Senha recusada nesta execução: não digita de novo (no máximo uma tentativa com falha, para não bloquear o usuário de teste). */
  private senhaRecusada = false;
  private senhaDigitada = false;
  private execucaoDaSenha?: string;
  private otpRequestedAt = Date.now();
  /** Instante do último toque: códigos OTP só valem se chegaram depois dele (G4). */
  get lastTapAt() { return this.otpRequestedAt; }

  constructor(public d: SessionDeps) {
    this.recognizer = new Recognizer(d.store, d.config.ia.desligada ? undefined : d.gateway);
    this.events = d.events ?? new EventEmitter();
  }

  get platform(): Platform { return this.d.driver.platform; }

  /** Lê a tela, trata transitórios por regra e devolve a leitura estável (passos 1 a 3 do laço). */
  async observe(run?: RunRecorder, maxWaitMs = 8000): Promise<Snapshot> {
    const end = Date.now() + maxWaitMs;
    let lastAct = '';
    const settle = this.d.config.limites.leituraEstavelMs ?? (this.platform === 'web' ? 120 : 0);
    let previous: string | null = null;
    for (;;) {
      const raw = await this.d.driver.snapshot();
      // Toda leitura confere o ambiente: um redirecionamento para produção no meio da execução também aborta.
      this.d.safety.assertEnvironment(raw.app, { inicial: !this.envChecked });
      this.envChecked = true;
      const snap = normalize(raw, { dynamicPatterns: this.dynamicPatterns() });
      if (run && run.id !== this.execucaoDaSenha) this.novaExecucao(run.id);
      // Depois de digitar a senha, a primeira recusa encerra a execução: tentar de novo pode bloquear o usuário de teste.
      if (run && this.senhaDigitada && this.d.safety.loginRecusado(snap)) { this.senhaRecusada = true; this.pararPorSenhaRecusada(run); }
      // Leitura estável: duas leituras seguidas iguais (a tela pode estar no meio de uma transição)
      if (settle > 0 && snap.signature !== previous && Date.now() < end) {
        previous = snap.signature;
        if (settle) await sleep(settle);
        continue;
      }
      const v = checkTransient(snap);
      if (v.kind === 'none' || Date.now() > end) return snap;
      if (v.kind === 'wait') { await sleep(250); continue; }
      const sig = `${v.reason}|${v.action.label}`;
      if (sig === lastAct) return snap; // a regra não resolveu; segue com a tela como está
      lastAct = sig;
      run?.note(`transitório: ${v.reason}`);
      const t0 = Date.now();
      await this.d.driver.tap(v.action.selector!);
      // o diálogo aparece depois da ação que o provocou: entra na lista logo depois do passo dessa ação
      run?.deferStep({ screenId: null, screenName: v.reason, action: { ...v.action, optional: true }, layer: 'hash', decidedBy: 'regra', ms: Date.now() - t0, costUsd: 0, note: 'transitório' });
      previous = null; // exige nova leitura estável depois de agir
    }
  }

  private dynamicPatterns() {
    return Object.values(this.d.config.massa)
      .filter((v) => v && v.length >= 3 && !/^\d+$/.test(v))
      .map((v) => ({ re: new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), token: '<dado>' }));
  }

  /** Reconhece a tela; se for nova e `create`, nomeia e grava no mapa (passo 4). */
  async identify(snap: Snapshot, run: RunRecorder, create = false): Promise<{ screen?: Screen; layer: StepRecord['layer'] }> {
    const rec = await this.recognizer.recognize(snap, { runId: run.id, journey: run.journey }, () => this.d.driver.screenshot());
    run.addCost(rec.costUsd);
    if (rec.screenId) {
      let screen = (await this.d.store.get(rec.screenId))!;
      if (screen.signature.startsWith('csv:')) {
        // Tela vinda do CSV vista pela primeira vez: adota a assinatura real e confere (AGT-306)
        screen.signature = snap.signature;
        screen.tokens = snap.tokens;
        screen.title = snap.title;
        const counts = reconcile(screen, snap);
        run.note(`CSV conferido em ${screen.name}: ${JSON.stringify(counts)}`);
        await this.d.store.save(screen);
      } else if (create) {
        screen = await this.d.store.mergeSnapshot(screen, snap, this.d.config.build);
      }
      return { screen, layer: rec.layer };
    }
    if (!create) return { layer: rec.layer };
    const name = await this.nameScreen(snap, run);
    const screen = await this.d.store.createFromSnapshot(snap, name, this.d.config.build);
    screen.journey = journeyFor(this.d.config, screen.id, screen.name);
    if (this.d.safety.looksLikeConfirmation(snap)) screen.tags.push('confirmacao_transacao');
    try { screen.dhash = dhash(await this.d.driver.screenshot()); } catch { /* captura opcional */ }
    await this.d.store.save(screen);
    this.events.emit('evento', { tipo: 'tela.nova', tela: screen.id, nome: screen.name });
    return { screen, layer: 'nova' };
  }

  /** Nome pela regra (título); IA só para telas sem título (AGT-206). */
  async nameScreen(snap: Snapshot, run: RunRecorder): Promise<string> {
    if (snap.title && snap.title.length <= 60 && !/^<\w+>$/.test(snap.title)) return snap.title;
    if (this.d.gateway && !this.d.config.ia.desligada) {
      try {
        const r = await this.d.gateway.ask({
          task: 'nomear_tela', runId: run.id, platform: this.platform, maxTokens: 80,
          system: 'Dê um nome curto (até 4 palavras, português) para a tela de app bancário descrita. Responda só JSON: {"nome":"...","descricao":"..."}',
          prompt: describeSnapshot(snap),
          validate: (t) => !!parseJson<{ nome: string }>(t)?.nome,
        });
        run.addCost(r.costUsd, r.tier);
        return parseJson<{ nome: string }>(r.text)!.nome.slice(0, 60);
      } catch (e) {
        if (!(e instanceof BudgetExceeded)) run.note(`falha ao nomear com IA: ${(e as Error).message}`);
      }
    }
    const first = snap.elements.find((e) => e.label && !e.editable);
    return first ? first.shape.slice(0, 40) : `Tela ${slug(snap.signature.slice(0, 6))}`;
  }

  /** Rola a tela para baixo e funde os elementos que aparecem (G9). */
  async scanBelowFold(screen: Screen, snap: Snapshot, maxScrolls = 3): Promise<Screen> {
    let merged = snap;
    for (let i = 0; i < maxScrolls; i++) {
      await this.d.driver.scroll('down');
      const next = normalize(await this.d.driver.snapshot());
      const before = merged.elements.length;
      merged = mergeSnapshots(merged, next);
      if (merged.elements.length === before) break;
    }
    if (merged.elements.length > snap.elements.length) {
      for (let i = 0; i < maxScrolls; i++) await this.d.driver.scroll('up');
      return this.d.store.mergeSnapshot(screen, merged);
    }
    return screen;
  }

  /**
   * Preenche campos da tela com a massa, o plano ou o OTP (sem IA).
   * Cada preenchimento vira um passo com o nome da variável, nunca com o valor (vai para o spec gerado).
   */
  async autofill(screen: Screen, snap: Snapshot, inputs: Record<string, string>, run: RunRecorder): Promise<void> {
    const values: Record<string, string> = { ...this.d.config.massa, ...inputs };
    for (const ui of snap.elements) {
      const el = screen.elements.find((e) => e.id === ui.key);
      if (ui.role === 'keypad') {
        const pass = values.senha ?? values.password;
        const hasSenhaContext = /senha|password/i.test(snap.title + snap.elements.map((e) => e.label).join(' '));
        if (pass && hasSenhaContext) {
          this.conferirSenhaAntesDeDigitar(snap, run);
          const t0 = Date.now();
          await this.d.driver.typeOnKeypad(pass);
          run.step({ screenId: screen.id, screenName: screen.name, action: { kind: 'keypad', text: '${SENHA}', label: 'teclado numérico' }, layer: 'hash', decidedBy: 'regra', ms: Date.now() - t0, costUsd: 0 });
        }
        continue;
      }
      if (!ui.editable) continue;
      const v = await this.valueFor(ui.label, el, values);
      if (!v) continue;
      if (v.env === 'SENHA' || v.env === 'PASSWORD' || (/senha|password/i.test(ui.label) && !/nova senha|confirm/i.test(ui.label))) this.conferirSenhaAntesDeDigitar(snap, run);
      const t0 = Date.now();
      await this.d.driver.type(ui.selector, v.value);
      // valores do objetivo (não sensíveis) vão como padrão no spec; os da massa ficam só na variável
      const fromInputs = v.env && Object.entries(inputs).some(([k, x]) => x === v.value && k.toUpperCase() === v.env);
      const text = v.env ? (fromInputs ? `\${${v.env}=${v.value}}` : `\${${v.env}}`) : v.value;
      run.step({ screenId: screen.id, screenName: screen.name, action: { kind: 'type', selector: ui.selector, elementKey: ui.key, text, label: ui.label }, layer: 'hash', decidedBy: 'regra', ms: Date.now() - t0, costUsd: 0 });
    }
  }

  /** O limite de uma tentativa com falha vale por execução. */
  private novaExecucao(id: string) { this.execucaoDaSenha = id; this.senhaDigitada = false; this.senhaRecusada = false; }

  /** Para a execução em vez de digitar a senha de novo depois de uma recusa. */
  private conferirSenhaAntesDeDigitar(snap: Snapshot, run: RunRecorder) {
    if (run.id !== this.execucaoDaSenha) this.novaExecucao(run.id);
    if (this.d.safety.loginRecusado(snap)) this.senhaRecusada = true;
    if (this.senhaRecusada) this.pararPorSenhaRecusada(run);
    this.senhaDigitada = true;
  }

  private pararPorSenhaRecusada(run?: RunRecorder): never {
    run?.note('senha recusada: o agente não tenta de novo');
    throw new AgentError('LOGIN', 'A senha da massa de teste foi recusada. O agente parou para não bloquear o usuário de teste: confira a senha em Configurações › Massa.');
  }

  private async valueFor(label: string, el: ScreenElement | undefined, values: Record<string, string>): Promise<{ value: string; env?: string } | undefined> {
    const envOf = (k: string) => k.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    if (el?.sample) {
      const keys: string[] = [];
      const value = el.sample.replace(/\{(\w+)\}/g, (_, k) => { keys.push(k); return values[k] ?? ''; });
      return { value, env: keys.length === 1 && el.sample === `{${keys[0]}}` ? envOf(keys[0]) : el.sensitive ? 'DADO_SENSIVEL' : undefined };
    }
    const l = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (/codigo|otp|token|sms/.test(l)) {
      if (values.otp) return { value: values.otp, env: 'OTP' };
      if (this.d.otp) return { value: await this.d.otp.getOtp({ recipient: values.telefone ?? values.cpf ?? 'padrao', since: this.otpRequestedAt - 2000 }), env: 'OTP' };
      return undefined;
    }
    for (const [k, v] of Object.entries(values)) {
      const key = k.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/_/g, ' ');
      if (l.includes(key) || key.split(' ').every((w) => l.includes(w))) return { value: v, env: envOf(k) };
    }
    if (/valor/.test(l) && values.valor_minimo) return { value: values.valor_minimo, env: 'VALOR_MINIMO' };
    return undefined;
  }

  /** Executa uma ação com o seletor principal e, se falhar, com o reserva. */
  async act(action: Action, el?: { selector: ScreenElement['selector']; fallback?: ScreenElement['fallback'] }): Promise<number> {
    const t0 = Date.now();
    // G4: o SMS sai quando o app navega para a tela do código; só valem códigos posteriores a este toque.
    if (action.kind === 'tap') this.otpRequestedAt = t0;
    const d = this.d.driver;
    const run = async (sel: ScreenElement['selector']) => {
      switch (action.kind) {
        case 'tap': return d.tap(sel);
        case 'type': return d.type(sel, action.text ?? '');
        case 'keypad': return d.typeOnKeypad(action.text ?? '');
        case 'scroll': return d.scroll(action.direction ?? 'down');
        case 'back': return d.back();
        case 'wait': return sleep(300);
      }
    };
    const sel = action.selector ?? el?.selector;
    if (!sel && (action.kind === 'tap' || action.kind === 'type')) throw new AgentError('SELECTOR', 'Ação sem seletor');
    try {
      await run(sel!);
    } catch (e) {
      if (!el?.fallback) throw e;
      await run(el.fallback);
    }
    return Date.now() - t0;
  }

  check(action: Action, snap: Snapshot, screen: Screen | undefined, ctx: SafetyContext) {
    return this.d.safety.check(action, snap, screen, ctx);
  }

  newRun(kind: RunResult['kind'], extra: Partial<RunResult> = {}): RunRecorder {
    return new RunRecorder(this, kind, extra);
  }
}

/** Grava passos, custo e resultado de uma execução; emite eventos para o painel. */
export class RunRecorder {
  readonly id = randomUUID();
  readonly startedAt = Date.now();
  readonly steps: StepRecord[] = [];
  private notes: string[] = [];
  private cost = 0;
  journey?: string;
  assertions?: string[];
  modo?: string;
  constructor(private s: Session, private kind: RunResult['kind'], private extra: Partial<RunResult>) {
    this.journey = extra.journey;
    s.events.emit('evento', { tipo: 'execucao.iniciada', id: this.id, kind, alvo: s.d.driver.target, objetivo: extra.objective });
  }
  addCost(usd: number, _tier?: string) { this.cost += usd; }
  note(msg: string) { this.notes.push(safeLog(msg)); }
  private deferred: Omit<StepRecord, 'index'>[] = [];
  step(rec: Omit<StepRecord, 'index'>) {
    this.push(rec);
    const pending = this.deferred;
    this.deferred = [];
    for (const p of pending) this.push(p);
  }
  deferStep(rec: Omit<StepRecord, 'index'>) { this.deferred.push(rec); }
  private push(rec: Omit<StepRecord, 'index'>) {
    const r = { ...rec, index: this.steps.length + 1, note: rec.note ? safeLog(rec.note) : undefined };
    this.steps.push(r);
    this.s.events.emit('evento', { tipo: 'execucao.passo', id: this.id, passo: r });
  }
  async finish(status: RunResult['status'], message?: string, findings?: RunResult['findings']): Promise<RunResult> {
    for (const p of this.deferred) this.push(p);
    this.deferred = [];
    // AGT-1502: execução que falhou já sai com a causa provável pela rede
    if ((status === 'falhou' || status === 'erro') && this.s.d.driver.networkLog) this.note(probableCause(this.s.d.driver.networkLog(), Date.now(), { janelaMs: Date.now() - this.startedAt + 1000 }).resumo);
    const endedAt = Date.now();
    const minutes = (endedAt - this.startedAt) / 60_000;
    const rate = this.s.d.config.custos.devices[this.s.d.driver.target];
    const deviceUsd = rate ? ratePerMinute(rate) * minutes : 0;
    await this.s.d.ledger.record({ kind: 'device', usd: deviceUsd, minutes, runId: this.id, journey: this.journey, platform: this.s.platform, target: this.s.d.driver.target });
    // custo de IA já foi lançado pelo gateway com o runId; aqui só somamos para o resumo
    const result: RunResult = {
      runId: this.id, kind: this.kind, platform: this.s.platform, journey: this.journey, objective: this.extra.objective,
      status, steps: this.steps, startedAt: this.startedAt, endedAt, costUsd: this.cost + deviceUsd,
      message: [message ? safeLog(message) : undefined, ...this.notes].filter(Boolean).join('\n') || undefined, findings, assertions: this.assertions, modo: this.modo,
    };
    await this.s.d.db.put('runs', this.id, { ...result, target: this.s.d.driver.target });
    // BrowserStack não sabe se o teste passou: marcamos a sessão com o resultado e um motivo curto e mascarado
    if (this.s.d.driver.reportStatus && status !== 'parou_em_seguranca') {
      const motivo = status === 'passou' ? `${this.journey ?? this.kind}: passou` : `${this.journey ?? this.kind}: ${(result.message ?? status).split('\n')[0]}`;
      await this.s.d.driver.reportStatus(status === 'passou' ? 'passed' : 'failed', motivo);
    }
    this.s.events.emit('evento', { tipo: 'execucao.finalizada', id: this.id, status, custo: result.costUsd });
    return result;
  }
}
