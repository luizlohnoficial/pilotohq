import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Action, Finding, RunResult, Snapshot } from '../core/types.js';
import { pastaArquivos } from '../core/config.js';
import type { ScreenshotMask } from '../drivers/driver.js';
import { probableCause } from './rca.js';
import { mask as maskText } from '../ai/mask.js';
import { BudgetExceeded, parseJson } from '../ai/gateway.js';
import { describeSnapshot } from '../perception/recognizer.js';
import type { Screen } from '../map/store.js';
import type { RunRecorder, Session } from './session.js';

/**
 * Exploração caça-falhas (AGT-601 a 604). Anda pelo app preferindo o que foi menos visitado,
 * com oráculos baratos a cada passo. A IA só sugere caminhos quando a cobertura para de crescer.
 */

export interface ExploreOptions {
  /** ia_total: a IA escolhe cada passo da exploração (com teto de custo da sessão). */
  modo?: 'economico' | 'ia_total';
  maxMinutes?: number;
  maxSteps?: number;
  maxAiUsd?: number;
  evidenceDir?: string;
  stagnationSteps?: number;
  seed?: number;
}

export const ERROR_TEXT = /algo deu errado|erro inesperado|ocorreu um erro|tente novamente mais tarde|servi[cç]o indispon[ií]vel|falha na comunica|\bops\b|exception|stack ?trace|null(pointer)?|undefined/i;

function rng(seed: number) {
  let x = seed || 1;
  return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return ((x >>> 0) % 10_000) / 10_000; };
}

/** Oráculos (AGT-601): devolve as falhas observadas nesta leitura. */
export function oracles(snap: Snapshot, ctx: { expectedApp?: string; stepMs: number; slowMs: number; driverEvents: { kind: string; detail: string }[] }): Omit<Finding, 'id' | 'screenId' | 'signature' | 'steps' | 'occurrences'>[] {
  const out: Omit<Finding, 'id' | 'screenId' | 'signature' | 'steps' | 'occurrences'>[] = [];
  if (ctx.expectedApp && snap.platform !== 'web' && snap.app && snap.app !== ctx.expectedApp) out.push({ kind: 'saiu_do_app', detail: `app em primeiro plano: ${snap.app}` });
  if (snap.elements.length === 0) out.push({ kind: 'tela_em_branco', detail: 'nenhum elemento na árvore após esperar' });
  const err = snap.elements.find((e) => ERROR_TEXT.test(e.label));
  if (err) out.push({ kind: 'erro_generico', detail: `mensagem de erro: "${err.shape}"` });
  if (ctx.stepMs > ctx.slowMs) out.push({ kind: 'lento', detail: `passo levou ${ctx.stepMs} ms (limite ${ctx.slowMs} ms)` });
  for (const ev of ctx.driverEvents) {
    if (ev.kind === 'crash') out.push({ kind: 'crash', detail: ev.detail });
    // "Failed to load resource" repete o evento HTTP (e inclui favicon 404): fica só o HTTP 5xx
    if (ev.kind === 'console' && !/Failed to load resource/i.test(ev.detail)) out.push({ kind: 'console', detail: ev.detail });
    if (ev.kind === 'http' && /^5\d\d/.test(ev.detail)) out.push({ kind: 'http', detail: ev.detail });
  }
  return out;
}

const SENSITIVE_SHAPE = /<valor>|<cpf>|<cnpj>|<nome>|<email>|<telefone>|<dado>|<n>/;

/** Elementos com dado pessoal ou financeiro: saem tarjados na evidência (LGPD). */
export function sensitiveMask(snap: Snapshot): ScreenshotMask {
  const els = snap.elements.filter((e) => e.editable || SENSITIVE_SHAPE.test(e.shape) || Object.keys(maskText(e.label).hits).length > 0);
  return { selectors: els.map((e) => e.selector), rects: els.map((e) => e.bounds).filter((b): b is [number, number, number, number] => !!b) };
}

export async function explore(s: Session, opts: ExploreOptions = {}): Promise<RunResult> {
  const run = s.newRun('explorar');
  run.modo = (opts.modo ?? s.d.config.ia.modoPadrao) === 'ia_total' ? 'ia_total' : 'economico';
  const deadline = Date.now() + (opts.maxMinutes ?? s.d.config.limites.minutosExploracao) * 60_000;
  const maxSteps = opts.maxSteps ?? 200;
  const aiTotal = (opts.modo ?? s.d.config.ia.modoPadrao) === 'ia_total';
  const maxAiUsd = opts.maxAiUsd ?? (aiTotal ? s.d.config.ia.tetoPorExecucaoUsd ?? 0.5 : 0.05);
  const stagnation = opts.stagnationSteps ?? (aiTotal ? 0 : 15);
  const random = rng(opts.seed ?? Date.now());
  const visits = new Map<string, number>();
  const findings = new Map<string, Finding>();
  const trail: Action[] = [];
  const a11yChecked = new Set<string>();
  let aiSpent = 0;
  let lastNew = 0;
  const evidenceDir = opts.evidenceDir ?? join(pastaArquivos(s.d.config), 'evidencias');
  const expectedApp = s.d.driver.platform === 'web' ? undefined : (s.d.config.alvos[s.d.driver.target]?.appium?.appId);

  try {
    await s.d.driver.restart();
    let snap = await s.observe(run);
    let screen = (await s.identify(snap, run, true)).screen;
    s.d.driver.drainEvents(); // descarta eventos de execuções anteriores

    for (let step = 0; step < maxSteps && Date.now() < deadline; step++) {
      const clickable = snap.elements.filter((e) => e.clickable && e.role !== 'keypad');
      const allowed = clickable.filter((e) => s.check({ kind: 'tap', elementKey: e.key, label: e.label }, snap, screen, { mode: 'explorar' }).allow);
      if (!allowed.length) {
        await s.d.driver.back();
        snap = await s.observe(run);
        screen = (await s.identify(snap, run, true)).screen;
        trail.push({ kind: 'back' });
        continue;
      }
      // menos visitado primeiro, com um pouco de acaso
      let pick = allowed
        .map((e) => ({ e, w: (visits.get(`${screen?.id}|${e.key}`) ?? 0) + random() * 0.9 }))
        .sort((a, b) => a.w - b.w)[0].e;

      // AGT-603: cobertura estagnada → pede sugestão à IA, dentro do teto da sessão
      if (step - lastNew >= stagnation && s.d.gateway && !s.d.config.ia.desligada && aiSpent < maxAiUsd) {
        try {
          const r = await s.d.gateway.ask({
            task: 'explorar', runId: run.id, platform: s.platform, maxTokens: 80, knownValues: Object.values(s.d.config.massa),
            system: 'Você explora um app bancário em homologação procurando defeitos. Escolha o elemento com mais chance de levar a uma área ainda não visitada. Responda só JSON: {"elemento":"<chave>"}',
            prompt: `Tela:\n${describeSnapshot(snap)}\n\nTocáveis (visitas):\n${allowed.map((e) => `${e.key} (${visits.get(`${screen?.id}|${e.key}`) ?? 0})`).join('\n')}`,
            validate: (t) => allowed.some((e) => e.key === parseJson<{ elemento: string }>(t)?.elemento),
          });
          aiSpent += r.costUsd;
          run.addCost(r.costUsd, r.tier);
          pick = allowed.find((e) => e.key === parseJson<{ elemento: string }>(r.text)!.elemento)!;
          lastNew = step;
        } catch (e) {
          if (e instanceof BudgetExceeded) aiSpent = maxAiUsd;
        }
      }

      const key = `${screen?.id}|${pick.key}`;
      if (!visits.has(key)) lastNew = step;
      visits.set(key, (visits.get(key) ?? 0) + 1);
      const action: Action = { kind: 'tap', elementKey: pick.key, selector: pick.selector, label: pick.label };
      if (screen) await s.autofill(screen, snap, {}, run);
      let ms = 0;
      try { ms = await s.act(action); } catch { continue; }
      trail.push(action);
      const before = screen;
      snap = await s.observe(run);
      const id = await s.identify(snap, run, true);
      screen = id.screen;
      if (before && screen && before.id !== screen.id) await s.d.store.addTransition(before.id, pick.key, screen.id, 'tap', ms, s.d.config.build);
      run.step({ screenId: screen?.id ?? null, screenName: screen?.name, action, layer: id.layer, decidedBy: 'regra', ms, costUsd: 0 });

      const found = oracles(snap, { expectedApp, stepMs: ms, slowMs: s.d.config.limites.passoLentoMs, driverEvents: s.d.driver.drainEvents() });
      // AGT-804: acessibilidade, uma vez por tela (só web, via axe-core); só impacto sério ou crítico
      if (s.d.driver.accessibilityViolations && !a11yChecked.has(snap.signature)) {
        a11yChecked.add(snap.signature);
        for (const v of await s.d.driver.accessibilityViolations().catch(() => [])) {
          if (v.impact === 'serious' || v.impact === 'critical') found.push({ kind: 'acessibilidade', detail: `${v.id}: ${v.help} (${v.nodes} elemento(s))` });
        }
      }
      for (const f of found) {
        const signature = createHash('sha1').update(`${f.kind}|${screen?.id ?? snap.signature}|${f.detail.replace(/\d+/g, '#')}`).digest('hex').slice(0, 16);
        const cur = findings.get(signature) ?? (await s.d.db.get<Finding>('findings', signature));
        if (cur) { cur.occurrences++; findings.set(signature, cur); await s.d.db.put('findings', signature, cur); continue; }
        const finding: Finding & { status: string; at: number; runId: string; evidencia?: string; tela?: string } = {
          id: signature, ...f, screenId: screen?.id ?? null, signature, steps: trail.slice(-12), occurrences: 1,
          status: 'aberta', at: Date.now(), runId: run.id, tela: describeSnapshot(snap),
          causaProvavel: probableCause(s.d.driver.networkLog?.(), Date.now()).resumo,
        } as Finding & { status: string; at: number; runId: string; evidencia?: string; tela?: string; causaProvavel?: string };
        try {
          mkdirSync(evidenceDir, { recursive: true });
          const file = join(evidenceDir, `${signature}.png`);
          writeFileSync(file, await s.d.driver.screenshot(sensitiveMask(snap)));
          finding.evidencia = file;
        } catch { /* sem captura */ }
        findings.set(signature, finding);
        await s.d.db.put('findings', signature, finding);
        s.events.emit('evento', { tipo: 'falha.nova', id: signature, kind: f.kind, tela: screen?.name });
        run.note(`falha: ${f.kind} em ${screen?.name ?? 'tela desconhecida'} — ${f.detail}`);
      }
      if (found.some((f) => f.kind === 'erro_generico' || f.kind === 'tela_em_branco' || f.kind === 'saiu_do_app')) {
        await recover(s, run);
        snap = await s.observe(run);
        screen = (await s.identify(snap, run, true)).screen;
      }
    }
    const list = [...findings.values()];
    return run.finish(list.length ? 'falhou' : 'passou', `${visits.size} pares tela/elemento visitados, ${list.length} falhas`, list);
  } catch (e) {
    return run.finish('erro', (e as Error).message.split('\n')[0], [...findings.values()]);
  }
}

async function recover(s: Session, run: RunRecorder) {
  await s.d.driver.back();
  const snap = await s.observe(run);
  if (snap.elements.length === 0 || snap.elements.some((e) => ERROR_TEXT.test(e.label))) await s.d.driver.restart();
}

export type { Screen };
