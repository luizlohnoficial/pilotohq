import type { Action, RunResult, Snapshot } from '../core/types.js';
import type { Screen } from '../map/store.js';
import { BudgetExceeded, parseJson } from '../ai/gateway.js';
import { describeSnapshot } from '../perception/recognizer.js';
import type { RunRecorder, Session } from './session.js';
import { runObjectiveAi } from './ai-driver.js';
import { sensitiveMask } from './explorer.js';

/**
 * Testes em linguagem natural (AGT-501 a 507).
 * O objetivo vira um plano por regra sempre que possível; a IA entra só quando o grafo não basta.
 */

export interface Plan {
  targetScreenId: string;
  inputs: Record<string, string>;
  amountBrl?: number;
  assertions: Assertion[];
  /** O objetivo pede para concluir a transação (não só chegar à confirmação). */
  complete: boolean;
  decidedBy: 'regra' | 'haiku' | 'sonnet' | 'local' | 'cache';
}

export interface Assertion {
  kind: 'aparece' | 'nao_aparece' | 'livre' | 'visual';
  text: string;
}

const STOP = new Set(['a', 'o', 'as', 'os', 'de', 'da', 'do', 'das', 'dos', 'e', 'em', 'no', 'na', 'para', 'pra', 'com', 'um', 'uma', 'ate', 'que', 'tela', 'fazer', 'ir', 'abrir', 'ver', 'acessar', 'r', 'meu', 'minha', 'chave', 'valor', 'deve', 'aparecer', 'verificar', 'conferir', 'por', 'pelo', 'pela']);

export function words(s: string): string[] {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
}

function stem(w: string): string {
  // cartão/cartões → cart; investimentos → investimento; transferência → transferencia
  return w.replace(/(coes|cao)$/, 'c').replace(/(oes|aes|ao|ais|eis|s)$/, '');
}

/** Extrai entradas e verificações do texto (sem IA). */
export function parseObjective(input: string): { inputs: Record<string, string>; amountBrl?: number; assertions: Assertion[]; complete: boolean; rest: string } {
  let text = input;
  const inputs: Record<string, string> = {};
  let rest = text;
  let amountBrl: number | undefined;
  const amount = text.match(/R\$\s?([\d.]+(?:,\d{1,2})?)/i);
  if (amount) {
    amountBrl = Number(amount[1].replace(/\./g, '').replace(',', '.'));
    inputs.valor = amountBrl.toFixed(2).replace('.', ',');
    rest = rest.replace(amount[0], ' ');
  }
  const key = text.match(/chave\s+(?:pix\s+)?["']?([^\s"',]+)["']?/i);
  if (key) { inputs.chave = key[1]; inputs.chave_pix = key[1]; rest = rest.replace(key[0], ' '); }
  const assertions: Assertion[] = [];
  // AGT-1503: "verificar visualmente que o botão Confirmar aparece inteiro" → pergunta sobre a captura tarjada
  for (const m of text.matchAll(/(?:e\s+)?verificar\s+visualmente\s+(?:que\s+)?([^,.;]+)/gi)) {
    assertions.push({ kind: 'visual', text: m[1].trim() });
    rest = rest.replace(m[0], ' ');
  }
  text = text.replace(/(?:e\s+)?verificar\s+visualmente\s+(?:que\s+)?([^,.;]+)/gi, ' ');
  const re = /(?:e\s+)?(?:verificar|conferir|confirmar|checar|validar)?\s*(?:que\s+)?(n[aã]o\s+)?(?:deve\s+)?(?:aparece[r]?|mostra[r]?|exibe|exibir)\s+(?:o\s+|a\s+|os\s+|as\s+)?["“]?([^"”,.;]+)["”]?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    assertions.push({ kind: m[1] ? 'nao_aparece' : 'aparece', text: m[2].trim() });
    rest = rest.replace(m[0], ' ');
  }
  const complete = /\b(concluir|efetivar|finalizar|at[eé] o comprovante|comprovante)\b/i.test(text) && !/at[eé] a confirma/i.test(text);
  return { inputs, amountBrl, assertions, complete, rest };
}

/** Pontua telas pelo texto do objetivo: nome, título, elementos e sinônimos do CSV (AGT-504). */
export function scoreScreens(screens: Screen[], objective: string): { screen: Screen; score: number }[] {
  const q = words(objective).map(stem);
  if (!q.length) return [];
  const synonymTargets = new Map<string, number>();
  for (const s of screens) for (const e of s.elements) {
    if (!e.targetScreenId) continue;
    for (const syn of [e.name, e.label, ...e.synonyms]) {
      const w = words(syn).map(stem);
      if (w.length && w.every((x) => q.includes(x))) synonymTargets.set(e.targetScreenId, (synonymTargets.get(e.targetScreenId) ?? 0) + w.length);
    }
  }
  return screens
    .map((s) => {
      const name = new Set([...words(s.name), ...words(s.title)].map(stem));
      const body = new Set(s.elements.flatMap((e) => [...words(e.label), ...words(e.name)]).map(stem));
      let score = 0;
      for (const w of q) { if (name.has(w)) score += 3; else if (body.has(w)) score += 0.5; }
      score += (synonymTargets.get(s.id) ?? 0) * 2;
      if (s.tags.includes('confirmacao_transacao') && /confirma/i.test(objective)) score += 2;
      return { screen: s, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
}

export async function plan(s: Session, objective: string, run: RunRecorder): Promise<Plan> {
  const parsed = parseObjective(objective);
  const screens = await s.d.store.screens(s.platform);
  const ranked = scoreScreens(screens, parsed.rest);
  // Intenção de transação ("fazer um Pix", "pagar"): o destino natural é a tela de confirmação da jornada.
  const wantsTransaction = parsed.complete || /\b(fazer|enviar|pagar|transferir|realizar)\b/i.test(objective);
  if (wantsTransaction && ranked.length) {
    const conf = ranked.find((x) => x.screen.tags.includes('confirmacao_transacao') && x.score >= ranked[0].score - 1);
    if (conf) return { targetScreenId: conf.screen.id, inputs: parsed.inputs, amountBrl: parsed.amountBrl, assertions: parsed.assertions, complete: parsed.complete, decidedBy: 'regra' };
  }
  // Empate entre telas da mesma trilha: o destino é a mais funda a partir do início
  // ("fatura do cartão" → Fatura, que passa por Cartões e Detalhes do cartão).
  const close = ranked.filter((x) => ranked[0] && x.score >= ranked[0].score - 1.5).slice(0, 4);
  const start = await s.d.store.startScreen(s.platform);
  if (close.length > 1 && start) {
    const depth = await Promise.all(close.map(async (c) => (await s.d.store.path(start.id, c.screen.id))?.length ?? -1));
    // só vale se as telas estão encadeadas: a mais funda passa pelas outras
    const order = close.map((c, i) => ({ c, d: depth[i] })).filter((x) => x.d >= 0).sort((a, b) => b.d - a.d);
    if (order.length > 1) {
      const deepest = order[0];
      const chain = await s.d.store.path(start.id, deepest.c.screen.id);
      const onPath = new Set(chain?.map((t) => t.from));
      if (order.slice(1).every((o) => onPath.has(o.c.screen.id))) {
        return { targetScreenId: deepest.c.screen.id, inputs: parsed.inputs, amountBrl: parsed.amountBrl, assertions: parsed.assertions, complete: parsed.complete, decidedBy: 'regra' };
      }
    }
  }
  const [a, b] = ranked;
  if (a && (!b || a.score - b.score >= 1.5)) {
    return { targetScreenId: a.screen.id, inputs: parsed.inputs, amountBrl: parsed.amountBrl, assertions: parsed.assertions, complete: parsed.complete, decidedBy: 'regra' };
  }
  if (!s.d.gateway || s.d.config.ia.desligada) {
    if (a) return { targetScreenId: a.screen.id, inputs: parsed.inputs, amountBrl: parsed.amountBrl, assertions: parsed.assertions, complete: parsed.complete, decidedBy: 'regra' };
    throw new Error('Não encontrei no mapa uma tela para esse objetivo. Rode o mapeamento ou importe o CSV da jornada.');
  }
  const list = (ranked.length ? ranked.slice(0, 15).map((x) => x.screen) : screens.slice(0, 60))
    .map((x) => `${x.id} | ${x.name}${x.tags.includes('confirmacao_transacao') ? ' | confirmação' : ''}`).join('\n');
  let r: Awaited<ReturnType<NonNullable<typeof s.d.gateway>['ask']>>;
  try {
    r = await s.d.gateway.ask({
    task: 'planejar', runId: run.id, platform: s.platform, maxTokens: 200, knownValues: Object.values(s.d.config.massa),
    system: 'Você planeja testes de um app bancário. Dado um objetivo e as telas do mapa (id | nome), escolha a tela de destino. Responda só JSON: {"tela_destino":"<id>","concluir":true|false}',
    prompt: `Objetivo: ${objective}\n\nTelas:\n${list}`,
    validate: (t) => { const j = parseJson<{ tela_destino: string }>(t); return !!j && screens.some((x) => x.id === j.tela_destino); },
    });
  } catch (e) {
    // IA indisponível, sem orçamento ou resposta inválida: segue com o melhor palpite da regra
    if (!a) throw e;
    run.note(`IA não decidiu o plano (${(e as Error).message}); usando a melhor tela pela regra`);
    return { targetScreenId: a.screen.id, inputs: parsed.inputs, amountBrl: parsed.amountBrl, assertions: parsed.assertions, complete: parsed.complete, decidedBy: 'regra' };
  }
  run.addCost(r.costUsd, r.tier);
  const j = parseJson<{ tela_destino: string; concluir?: boolean }>(r.text)!;
  return { targetScreenId: j.tela_destino, inputs: parsed.inputs, amountBrl: parsed.amountBrl, assertions: parsed.assertions, complete: parsed.complete || !!j.concluir, decidedBy: r.tier as Plan['decidedBy'] };
}

export type RunMode = 'economico' | 'ia_total';

export interface ObjectiveOptions {
  /** Padrão: o modo configurado no painel (ia.modoPadrao), ou econômico. */
  modo?: RunMode;
  /** Teto de IA desta execução no modo IA total (US$). */
  maxUsd?: number;
  flowId?: string;
  journey?: string;
  maxDeviations?: number;
}

/** Executa o objetivo pelo grafo (AGT-502), corrigindo desvios por regra (AGT-503) e só então com IA. */
export async function runObjective(s: Session, objective: string, opts: ObjectiveOptions = {}): Promise<RunResult> {
  const modo = opts.modo ?? s.d.config.ia.modoPadrao ?? 'economico';
  if (modo === 'ia_total') return runObjectiveAi(s, objective, { flowId: opts.flowId, journey: opts.journey, maxUsd: opts.maxUsd });
  const run = s.newRun('objetivo', { objective, journey: opts.journey });
  run.note('modo: econômico (mapa e regras; IA só em desvio)');
  run.modo = 'economico';
  try {
    const p = await plan(s, objective, run);
    const target = (await s.d.store.get(p.targetScreenId))!;
    run.journey = opts.journey ?? target.journey;
    run.note(`plano (${p.decidedBy}): ir até "${target.name}"${p.complete ? ' e concluir' : ''}`);
    const ctx = { mode: 'objetivo' as const, flowId: opts.flowId, amountBrl: p.amountBrl };

    await s.d.driver.restart();
    let snap = await s.observe(run);
    let screen = (await s.identify(snap, run, false)).screen;
    let deviations = 0;
    const maxDev = opts.maxDeviations ?? 3;
    let guard = 0;

    // AGT-1504: ciclo = o mesmo toque na mesma tela pela 3ª vez. A transição vira suspeita e o caminho a evita.
    const tries = new Map<string, number>();
    const suspect = new Set<string>();
    while (screen?.id !== target.id) {
      if (++guard > 40) return run.finish('falhou', 'Limite de passos atingido sem chegar ao destino');
      const path = screen
        ? (suspect.size ? await s.d.store.path(screen.id, target.id, (t) => suspect.has(`${t.from}|${t.elementId}`)) : await s.d.store.path(screen.id, target.id))
        : null;
      let action: Action | undefined;
      let decidedBy: Parameters<RunRecorder['step']>[0]['decidedBy'] = 'grafo';
      if (path && path.length) {
        const el = screen!.elements.find((e) => e.id === path[0].elementId)!;
        const ui = snap.elements.find((u) => u.key === el.id);
        action = { kind: 'tap', elementKey: el.id, selector: ui?.selector ?? el.selector, label: el.label };
      } else {
        if (++deviations > maxDev) return run.finish('falhou', `Saiu do caminho conhecido ${maxDev} vezes; última tela: ${screen?.name ?? 'desconhecida'}`);
        const dec = await decideWithAi(s, run, snap, objective, target);
        if (!dec) {
          await s.d.driver.back();
          snap = await s.observe(run);
          screen = (await s.identify(snap, run, false)).screen;
          run.step({ screenId: screen?.id ?? null, screenName: screen?.name, action: { kind: 'back' }, layer: 'hash', decidedBy: 'regra', ms: 0, costUsd: 0, note: 'desvio: voltar' });
          continue;
        }
        action = dec.action;
        decidedBy = dec.decidedBy;
      }
      const loopKey = `${screen?.id ?? snap.signature}|${action.elementKey ?? action.kind}`;
      const n = (tries.get(loopKey) ?? 0) + 1;
      tries.set(loopKey, n);
      if (n >= 3) {
        suspect.add(loopKey);
        run.note(`ciclo: "${action.label}" em ${screen?.name ?? 'tela desconhecida'} repetido sem chegar ao destino; buscando outro caminho`);
        if (++deviations > maxDev) return run.finish('falhou', `Ciclo em ${screen?.name ?? 'tela desconhecida'}: "${action.label}" não leva ao destino`);
        continue;
      }
      const v = s.check(action, snap, screen, ctx);
      if (!v.allow) return run.finish('parou_em_seguranca', v.reason);
      if (screen) await s.autofill(screen, snap, p.inputs, run);
      const ms = await s.act(action, screen?.elements.find((e) => e.id === action!.elementKey));
      snap = await s.observe(run);
      const id = await s.identify(snap, run, false);
      screen = id.screen;
      run.step({ screenId: screen?.id ?? null, screenName: screen?.name, action, layer: id.layer, decidedBy, ms, costUsd: 0 });
    }

    if (p.complete) {
      // Na confirmação: só fluxo liberado conclui (AGT-507)
      if (screen.tags.includes('confirmacao_transacao') || s.d.safety.looksLikeConfirmation(snap)) {
        await s.autofill(screen, snap, p.inputs, run);
        const btn = snap.elements.find((e) => e.clickable && s.d.safety.cfg.blockedLabels.test(e.label))
          ?? snap.elements.find((e) => e.clickable && s.d.safety.cfg.weakBlockedLabels.test(e.label));
        if (!btn) return run.finish('falhou', 'Tela de confirmação sem botão de confirmar reconhecível');
        const action: Action = { kind: 'tap', elementKey: btn.key, selector: btn.selector, label: btn.label };
        const v = s.check(action, snap, screen, ctx);
        if (!v.allow) return run.finish('parou_em_seguranca', `${v.reason}. Para concluir, use um fluxo liberado (--fluxo).`);
        const ms = await s.act(action);
        snap = await s.observe(run);
        const id = await s.identify(snap, run, true);
        screen = id.screen!;
        run.step({ screenId: screen?.id ?? null, screenName: screen?.name, action, layer: id.layer, decidedBy: 'regra', ms, costUsd: 0, note: `fluxo liberado: ${opts.flowId}` });
      }
    }

    run.assertions = p.assertions.filter((a) => a.kind === 'aparece').map((a) => a.text);
    const failed = await checkAssertions(s, run, snap, p.assertions, objective);
    if (screen) { screen.lastStatus = failed.length ? 'falha' : 'ok'; await s.d.store.save(screen); }
    if (failed.length) return run.finish('falhou', `Verificação falhou: ${failed.join('; ')}`);
    return run.finish('passou', `Chegou em "${screen?.name}"`);
  } catch (e) {
    return run.finish('erro', (e as Error).message.split('\n')[0]);
  }
}

async function decideWithAi(s: Session, run: RunRecorder, snap: Snapshot, objective: string, target: Screen): Promise<{ action: Action; decidedBy: 'haiku' | 'sonnet' | 'local' | 'regra' } | null> {
  if (!s.d.gateway || s.d.config.ia.desligada) return null;
  const clickable = snap.elements.filter((e) => e.clickable);
  try {
    const r = await s.d.gateway.ask({
      task: 'decidir_acao', runId: run.id, platform: s.platform, maxTokens: 80, knownValues: Object.values(s.d.config.massa),
      system: 'Você conduz um teste num app bancário. Escolha o próximo elemento a tocar para chegar à tela de destino. Responda só JSON: {"elemento":"<chave>"} ou {"elemento":"voltar"}',
      prompt: `Objetivo: ${objective}\nDestino: ${target.name}\n\nTela atual:\n${describeSnapshot(snap)}\n\nChaves tocáveis:\n${clickable.map((e) => e.key).join('\n')}`,
      validate: (t) => { const j = parseJson<{ elemento: string }>(t); return !!j && (j.elemento === 'voltar' || clickable.some((e) => e.key === j.elemento)); },
    });
    run.addCost(r.costUsd, r.tier);
    const j = parseJson<{ elemento: string }>(r.text)!;
    if (j.elemento === 'voltar') return null;
    const el = clickable.find((e) => e.key === j.elemento)!;
    return { action: { kind: 'tap', elementKey: el.key, selector: el.selector, label: el.label }, decidedBy: (r.tier === 'cache' ? 'haiku' : r.tier) as 'haiku' };
  } catch (e) {
    if (e instanceof BudgetExceeded) run.note('teto de IA atingido: desvio tratado só por regra');
    return null;
  }
}

function norm(s: string) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Verificações determinísticas na árvore (AGT-505); IA só para frases que a regra não entende. */
export async function checkAssertions(s: Session, run: RunRecorder, snap: Snapshot, assertions: Assertion[], objective: string): Promise<string[]> {
  const failed: string[] = [];
  const hay = [snap.title, ...snap.elements.map((e) => e.label)].map(norm).join(' | ');
  for (const a of assertions) {
    if (a.kind === 'aparece' && !hay.includes(norm(a.text))) failed.push(`não apareceu "${a.text}"`);
    if (a.kind === 'nao_aparece' && hay.includes(norm(a.text))) failed.push(`apareceu "${a.text}"`);
    if (a.kind === 'visual') {
      if (!s.d.gateway || !s.d.gateway.allowImages) { failed.push(`verificação visual "${a.text}" não feita: envio de capturas está desligado na política de dados`); continue; }
      const png = await s.d.driver.screenshot(sensitiveMask(snap)); // sempre tarjada
      const r = await s.d.gateway.ask({
        task: 'verificar_visual', runId: run.id, maxTokens: 80, image: png, knownValues: Object.values(s.d.config.massa),
        system: 'Você confere a aparência de uma tela de app bancário. Áreas pretas são dados ocultados de propósito: ignore-as. Responda só JSON: {"passou":true|false,"motivo":"..."}',
        prompt: `Verificação: ${a.text}`,
        validate: (t) => typeof parseJson<{ passou: boolean }>(t)?.passou === 'boolean',
      });
      run.addCost(r.costUsd, r.tier);
      const j = parseJson<{ passou: boolean; motivo: string }>(r.text)!;
      if (!j.passou) failed.push(`visual: ${a.text} (${j.motivo})`);
      continue;
    }
    if (a.kind === 'livre' && s.d.gateway) {
      const r = await s.d.gateway.ask({
        task: 'asserir', runId: run.id, maxTokens: 80, knownValues: Object.values(s.d.config.massa),
        system: 'Avalie se a tela atende à verificação. Responda só JSON: {"passou":true|false,"motivo":"..."}',
        prompt: `Objetivo: ${objective}\nVerificação: ${a.text}\n\nTela:\n${describeSnapshot(snap)}`,
        validate: (t) => typeof parseJson<{ passou: boolean }>(t)?.passou === 'boolean',
      });
      run.addCost(r.costUsd, r.tier);
      const j = parseJson<{ passou: boolean; motivo: string }>(r.text)!;
      if (!j.passou) failed.push(`${a.text}: ${j.motivo}`);
    }
  }
  return failed;
}
