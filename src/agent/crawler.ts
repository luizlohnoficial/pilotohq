import { crawlerHints } from '../code/index.js';
import type { RunResult, Snapshot } from '../core/types.js';
import type { Screen } from '../map/store.js';
import type { RunRecorder, Session } from './session.js';

/**
 * Crawler seguro (AGT-205) com mapeamento incremental (AGT-209).
 * Percorre cada elemento tocável de cada tela uma vez, respeitando a política de segurança.
 * Navega de volta por `voltar` (barato) e, se não der, pelo caminho mais curto do grafo.
 */

export interface CrawlOptions {
  maxSteps?: number;
  maxMinutes?: number;
  incremental?: boolean;
  scanBelowFold?: boolean;
  /** Rótulos para tentar primeiro (ex.: caminho até telas que o código tem e o mapa ainda não). */
  preferir?: string[];
  /** Não ler as dicas do mapeamento pelo código. */
  semDicasDoCodigo?: boolean;
}

interface CrawlState {
  screenId: string;
  signature: string;
  tried: string[];
}

const FORWARD = /^(entrar|continuar|validar|avan[cç]ar|pr[oó]ximo|seguir|ok|acessar)$/i;
const CLEARING = /^(apagar|limpar|corrigir|excluir d[ií]gito)$/i;

export async function crawl(s: Session, opts: CrawlOptions = {}): Promise<RunResult> {
  const run = s.newRun('mapear');
  const maxSteps = opts.maxSteps ?? s.d.config.limites.passosMapeamento;
  const deadline = Date.now() + (opts.maxMinutes ?? 30) * 60_000;
  const tried = new Map<string, Set<string>>();
  const prev = opts.incremental ? await s.d.db.list<CrawlState>('crawl_state') : [];
  const prevBy = new Map(prev.map((p) => [p.screenId, p]));

  const triedFor = (screen: Screen) => {
    if (!tried.has(screen.id)) {
      const p = prevBy.get(screen.id);
      // AGT-209: tela com a mesma assinatura do mapeamento anterior não precisa ser revisitada
      tried.set(screen.id, new Set(p && p.signature === screen.signature ? p.tried : []));
    }
    return tried.get(screen.id)!;
  };
  // E17: o código do app sugere por onde chegar às telas que o mapa ainda não tem
  const norm = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const hints = opts.preferir ?? (opts.semDicasDoCodigo ? [] : await crawlerHints(s.d.db, s.d.driver.platform).catch(() => []));
  const preferred = new Set(hints.map(norm));
  // Avançar primeiro; apagar/limpar por último (eles sujam campos e teclados já preenchidos)
  const rank = (label: string) => (preferred.has(norm(label)) ? -1 : FORWARD.test(label) ? 0 : CLEARING.test(label) ? 2 : 1);
  const untried = (screen: Screen) => screen.elements
    .filter((e) => e.clickable && !e.blocked && e.role !== 'keypad' && !triedFor(screen).has(e.id))
    .sort((a, b) => rank(a.label) - rank(b.label));
  const hasInputs = (sn: Snapshot) => sn.elements.some((e) => e.editable || e.role === 'keypad');

  try {
    await s.d.driver.restart();
    let snap = await s.observe(run);
    let { screen } = await s.identify(snap, run, true);
    if (!screen) throw new Error('não foi possível identificar a tela inicial');
    if (!screen.tags.includes('inicio')) { screen.tags.push('inicio'); await s.d.store.save(screen); }
    if (opts.scanBelowFold !== false) screen = await s.scanBelowFold(screen, snap);
    let steps = 0;

    while (steps < maxSteps && Date.now() < deadline) {
      let candidates = untried(screen!);
      if (candidates.length === 0) {
        // procura outra tela com elementos pendentes e vai até ela
        const pending = (await s.d.store.screens(s.platform)).filter((x) => untried(x).length > 0);
        if (pending.length === 0) break;
        const moved = await navigateToAny(s, run, screen!, pending);
        if (!moved) {
          for (const p of pending) for (const e of untried(p)) triedFor(p).add(e.id); // inalcançáveis
          break;
        }
        ({ snap, screen } = moved);
        candidates = untried(screen!);
        if (!candidates.length) continue;
      }
      const el = candidates[0];
      triedFor(screen!).add(el.id);
      const ui = snap.elements.find((u) => u.key === el.id);
      if (!ui) continue; // elemento não está visível agora (abaixo da dobra); fica para outra visita
      const action = { kind: 'tap' as const, elementKey: el.id, selector: ui.selector, label: el.label };
      const verdict = s.check(action, snap, screen, { mode: 'mapear' });
      if (!verdict.allow) {
        run.step({ screenId: screen!.id, screenName: screen!.name, action, layer: 'hash', decidedBy: 'regra', ms: 0, costUsd: 0, note: `bloqueado: ${verdict.reason}` });
        continue;
      }
      await s.autofill(screen!, snap, {}, run);
      let ms: number;
      try {
        ms = await s.act(action, ui);
      } catch (e) {
        run.step({ screenId: screen!.id, screenName: screen!.name, action, layer: 'hash', decidedBy: 'grafo', ms: 0, costUsd: 0, note: `falhou ao tocar: ${(e as Error).message.split('\n')[0]}` });
        continue;
      }
      steps++;
      const from: Screen = screen!;
      const fromSnap = snap;
      snap = await s.observe(run);
      const id = await s.identify(snap, run, true);
      if (!id.screen) continue;
      const isNew = id.layer === 'nova';
      screen = id.screen;
      if (isNew && !screen.journey && from.journey) { screen.journey = from.journey; await s.d.store.save(screen); }
      if (isNew && opts.scanBelowFold !== false) screen = await s.scanBelowFold(screen, snap);
      await s.d.store.addTransition(from.id, el.id, screen.id, 'tap', ms, s.d.config.build);
      run.step({ screenId: screen.id, screenName: screen.name, action, layer: id.layer, decidedBy: 'regra', ms, costUsd: 0, note: isNew ? `tela nova: ${screen.name}` : undefined });

      // Toque que não saiu da tela com campos: o estado ficou sujo; recarrega a tela pelo caminho
      if (screen.id === from.id && hasInputs(fromSnap) && untried(from).length > 0) {
        const fresh = await navigateToAny(s, run, from, [from], true);
        if (fresh) { snap = fresh.snap; screen = fresh.screen; }
        continue;
      }
      // volta barata para a tela de origem, se ela ainda tem pendências
      if (screen.id !== from.id && untried(from).length > 0 && untried(screen).length === 0) {
        await s.d.driver.back();
        const back = await s.observe(run);
        const r = await s.identify(back, run, false);
        if (r.screen?.id === from.id) { snap = back; screen = r.screen; }
        else { snap = back; screen = r.screen ?? (await s.identify(back, run, true)).screen!; }
      }
    }
    await saveState(s, tried);
    const total = (await s.d.store.screens(s.platform)).length;
    return run.finish('passou', `${total} telas no mapa, ${steps} toques`);
  } catch (e) {
    await saveState(s, tried);
    return run.finish('erro', (e as Error).message);
  }
}

async function saveState(s: Session, tried: Map<string, Set<string>>) {
  for (const [screenId, set] of tried) {
    const screen = await s.d.store.get(screenId);
    if (screen) await s.d.db.put<CrawlState>('crawl_state', screenId, { screenId, signature: screen.signature, tried: [...set] });
  }
}

/** Vai até uma das telas pendentes: primeiro pelo caminho a partir da atual; senão reinicia o app. */
async function navigateToAny(s: Session, run: RunRecorder, current: Screen, targets: Screen[], forceRestart = false): Promise<{ snap: Snapshot; screen: Screen } | null> {
  for (const attempt of forceRestart ? [1] : [0, 1]) {
    let from = current;
    let snap: Snapshot | undefined;
    if (attempt === 1) {
      await s.d.driver.restart();
      snap = await s.observe(run);
      const r = await s.identify(snap, run, true);
      if (!r.screen) return null;
      from = r.screen;
      if (targets.some((t) => t.id === from.id)) return { snap, screen: from };
    }
    let best: Awaited<ReturnType<typeof s.d.store.path>> = null;
    for (const t of targets) {
      const p = await s.d.store.path(from.id, t.id);
      if (p && (!best || p.length < best.length)) best = p;
    }
    if (!best) continue;
    const res = await followPath(s, run, best.map((t) => ({ from: t.from, elementId: t.elementId, to: t.to })), {});
    if (res) return res;
  }
  return null;
}

/** Segue uma sequência de transições conhecidas, preenchendo campos pelo caminho. */
export async function followPath(
  s: Session, run: RunRecorder, path: { from: string; elementId: string; to: string }[], inputs: Record<string, string>,
): Promise<{ snap: Snapshot; screen: Screen } | null> {
  let snap = await s.observe(run);
  let screen = (await s.identify(snap, run, false)).screen;
  for (const t of path) {
    if (screen?.id !== t.from) return null;
    const el = screen.elements.find((e) => e.id === t.elementId);
    const ui = snap.elements.find((u) => u.key === t.elementId);
    if (!el) return null;
    await s.autofill(screen, snap, inputs, run);
    const action = { kind: 'tap' as const, elementKey: el.id, selector: ui?.selector ?? el.selector, label: el.label };
    const v = s.check(action, snap, screen, { mode: 'mapear' });
    if (!v.allow) return null;
    const ms = await s.act(action, el);
    snap = await s.observe(run);
    const id = await s.identify(snap, run, false);
    run.step({ screenId: id.screen?.id ?? null, screenName: id.screen?.name, action, layer: id.layer, decidedBy: 'grafo', ms, costUsd: 0 });
    screen = id.screen;
    if (!screen) return null;
  }
  return screen ? { snap, screen } : null;
}
