import type { AgentContext } from '../agent/factory.js';
import type { Finding, Platform, RunResult } from '../core/types.js';
import type { CostEntry } from '../costs/ledger.js';
import type { Screen, Transition } from '../map/store.js';
import { slug } from '../map/store.js';
import type { AgentRequest } from './queue.js';
import { metrics } from '../core/metrics.js';
import type { CodeReport } from '../code/index.js';

/**
 * Monta os dados do painel no formato que a interface usa (AGT-904 a 911, 1003 a 1005).
 * Tudo vem do banco: mapa, execuções, falhas, fila e custos reais.
 */

const KIND_TO_TIPO: Record<string, [string, string]> = {
  objetivo: ['executar', 'Executar teste'], explorar: ['explorar', 'Explorar'], mapear: ['mapear', 'Mapear'], conferir_csv: ['mapear', 'Mapear'],
};
const STATUS: Record<RunResult['status'], string> = { passou: 'Passou', falhou: 'Falhou', parou_em_seguranca: 'Interrompido', erro: 'Interrompido' };
const SEV: Record<Finding['kind'], string> = { crash: 'Alta', saiu_do_app: 'Alta', erro_generico: 'Alta', http: 'Alta', tela_em_branco: 'Média', console: 'Média', lento: 'Baixa', acessibilidade: 'Média', resiliencia: 'Alta' };
const LINE_COLORS = ['var(--l1)', 'var(--l2)', 'var(--l3)', 'var(--l4)', 'var(--l5)', 'var(--l6)'];

function layout(screens: Screen[], transitions: Transition[]) {
  const ids = new Set(screens.map((s) => s.id));
  const start = screens.find((s) => s.tags.includes('inicio')) ?? screens[0];
  const depth = new Map<string, number>();
  if (start) {
    depth.set(start.id, 0);
    const q = [start.id];
    while (q.length) {
      const cur = q.shift()!;
      for (const t of transitions) if (t.from === cur && ids.has(t.to) && !depth.has(t.to)) { depth.set(t.to, depth.get(cur)! + 1); q.push(t.to); }
    }
  }
  const maxD = Math.max(1, ...depth.values());
  for (const s of screens) if (!depth.has(s.id)) depth.set(s.id, maxD + 1);
  const cols = new Map<number, Screen[]>();
  for (const s of screens) { const d = depth.get(s.id)!; if (!cols.has(d)) cols.set(d, []); cols.get(d)!.push(s); }
  // Colunas por profundidade a partir do início, 170 px entre colunas e 76 px entre linhas:
  // o painel rola na horizontal quando o app tem muitas telas, em vez de encavalar nomes.
  const COL = 150, ROW = 76;
  const tallest = Math.max(1, ...[...cols.values()].map((l) => l.length));
  const out: { id: string; n: string; x: number; y: number; lx: number; ly: number; a: string; big?: boolean; visto?: number; jornada?: string }[] = [];
  for (const [d, list] of [...cols.entries()].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => (a.journey ?? '').localeCompare(b.journey ?? '') || a.name.localeCompare(b.name));
    const offset = ((tallest - list.length) * ROW) / 2;
    list.forEach((s, i) => {
      const x = 90 + d * COL;
      const y = Math.round(60 + offset + i * ROW);
      const n = s.name.length > 18 ? `${s.name.slice(0, 17)}…` : s.name;
      out.push({ id: s.id, n, x, y, lx: x, ly: y + 27, a: 'middle', big: s.tags.includes('inicio'), visto: s.updatedAt, jornada: s.journey });
    });
  }
  return { nodes: out, depth, width: 90 + Math.max(0, ...cols.keys()) * COL + 90, height: 60 + (tallest - 1) * ROW + 60 };
}

function screenStatus(s: Screen): string {
  if (s.tags.includes('so_codigo')) return 'cod';
  if (s.tags.includes('confirmacao_transacao') || s.elements.some((e) => e.blocked)) return 'bloq';
  const st = s.elements.map((e) => e.csvStatus).filter(Boolean);
  if (st.includes('nao_encontrado')) return 'nao';
  if (st.includes('divergente')) return 'div';
  if (s.source === 'csv' && s.signature.startsWith('csv:')) return 'nao';
  if (st.includes('confirmado')) return 'conf';
  return 'nova';
}

export async function panelData(ctx: AgentContext, queue: AgentRequest[]) {
  const now = Date.now();
  const realScreens = await ctx.store.screens();
  const realTransitions = await ctx.store.transitions();
  const platforms: Platform[] = ['android', 'ios', 'web'];
  // E17: telas que só existem no código entram no mapa como estações tracejadas, ligadas pelo grafo do código
  const codigo = await ctx.db.get<CodeReport>('codigo', 'ultima').catch(() => undefined);
  const screens = [...realScreens];
  const transitions = [...realTransitions];
  if (codigo) for (const rec of codigo.conciliacao) {
    const idOf = new Map<string, string>();
    for (const t of rec.telas) idOf.set(t.classe, t.estado === 'confirmada' && t.telaId ? t.telaId : `codigo-${rec.plataforma}-${t.classe}`);
    for (const t of rec.telas) if (t.estado === 'so_codigo') {
      const ct = codigo.telas.find((x) => x.classe === t.classe);
      screens.push({ id: idOf.get(t.classe)!, name: t.nome, platform: rec.plataforma, signature: `codigo:${t.classe}`, tokens: [], title: t.nome, tags: ['so_codigo'], anchors: [], source: 'csv', visits: 0, updatedAt: codigo.analisadoEm,
        codigo: { classe: t.classe, arquivo: t.arquivo, rotas: t.rotas },
        elements: (ct?.elementos ?? []).filter((e) => e.rotulo || e.chave).slice(0, 40).map((e, i) => ({ id: `c${i}`, name: e.rotulo ?? e.chave ?? e.widget, role: e.tipo, label: e.rotulo ?? '', selector: { type: e.identificador || e.chave ? 'accessibility_id' as const : 'text' as const, value: e.identificador ?? e.chave ?? e.rotulo ?? e.widget }, editable: e.editavel, clickable: e.clicavel, synonyms: [], sensitive: !!e.sensivel, blocked: false, source: 'csv' as const })) });
    }
    for (const e of codigo.arestas) {
      const from = idOf.get(e.de), to = idOf.get(e.para);
      if (!from || !to || (!from.startsWith('codigo-') && !to.startsWith('codigo-'))) continue;
      transitions.push({ from, elementId: e.gatilho ?? e.via, to, kind: 'tap', count: 0, avgMs: 0 });
    }
  }

  const map: Record<string, unknown> = {};
  for (const p of platforms) {
    const list = screens.filter((s) => s.platform === p);
    const { nodes, depth, width, height } = layout(list, transitions);
    const journeys = [...new Set(list.map((s) => s.journey).filter(Boolean))] as string[];
    const start = list.find((s) => s.tags.includes('inicio'));
    const jornadaDe = new Map(list.map((s) => [s.id, s.journey]));
    // De onde se chega a cada tela: uma transição vinda da coluna anterior, de preferência da mesma jornada.
    // A linha da jornada parte dessa tela (a baldeação) e segue os caminhos reais, sem zigue-zague.
    const origem = (s: Screen) => {
      const d = depth.get(s.id)!;
      const vindas = transitions.filter((t) => t.to === s.id && t.from !== s.id && depth.get(t.from) === d - 1);
      return (vindas.find((t) => jornadaDe.get(t.from) === s.journey) ?? vindas[0])?.from;
    };
    const lines = journeys.map((j, i) => {
      const segs: [string, string][] = [];
      for (const s of list.filter((x) => x.journey === j).sort((a, b) => depth.get(a.id)! - depth.get(b.id)!)) {
        const de = origem(s);
        if (de) segs.push([de, s.id]);
      }
      const ids = [...new Set(segs.flat())];
      return { c: LINE_COLORS[i % LINE_COLORS.length], n: j, ids, segs };
    }).filter((l) => l.segs.length > 0);
    map[p] = { screens: nodes, lines, width, height, status: Object.fromEntries(list.map((s) => [s.id, screenStatus(s)])) };
  }
  const elems = Object.fromEntries(screens.map((s) => [s.id, s.elements.slice(0, 40).map((e) => [e.id, e.name, e.selector.type, e.selector.value, `${s.tags.includes('so_codigo') ? 'código' : e.source === 'csv' ? 'CSV' : 'observado'}${e.blocked ? ' · bloqueado' : ''}${e.csvStatus ? ` · ${e.csvStatus.replace('_', ' ')}` : ''}`])]));

  const ledger = await ctx.ledger.entries({ from: now - 180 * 86_400_000 });
  const aiByRun = new Map<string, { calls: number; usd: number }>();
  for (const e of ledger) if (e.kind === 'ia' && e.runId) { const c = aiByRun.get(e.runId) ?? { calls: 0, usd: 0 }; c.calls++; c.usd += e.usd; aiByRun.set(e.runId, c); }

  const runsRaw = await ctx.db.list<RunResult & { target?: string; requestId?: string; autor?: string }>('runs');
  const runs = runsRaw.sort((a, b) => b.startedAt - a.startedAt).slice(0, 300).map((r) => {
    const [tipoK, tipoBase] = KIND_TO_TIPO[r.kind] ?? ['executar', r.kind];
    const tipo = r.modo === 'ia_total' ? `${tipoBase} (IA total)` : tipoBase;
    const ai = aiByRun.get(r.runId) ?? { calls: 0, usd: 0 };
    return {
      id: r.requestId ?? r.runId.slice(0, 8), runId: r.runId, tipo, tipoK, plat: r.platform, alvo: (r.target ?? '').startsWith('bs-') ? 'bs' : 'local', device: r.target ?? '',
      obj: r.objective ?? (r.kind === 'explorar' ? 'Exploração' : r.kind === 'mapear' ? 'Mapeamento' : r.kind), status: STATUS[r.status], passos: r.steps.length,
      modo: r.modo ?? 'economico', calls: ai.calls, custo: ai.usd, dur: (r.endedAt - r.startedAt) / 1000, inicio: r.startedAt, autor: r.autor ?? 'CLI', jornada: r.journey, mensagem: r.message,
      log: r.steps.slice(0, 200).map((s) => ({ t: `${s.screenName ?? 'tela desconhecida'}: ${s.action ? `${s.action.kind} ${s.action.label ?? ''}` : ''}${s.note ? ` (${s.note})` : ''} [${s.layer}, ${s.decidedBy}, ${s.ms} ms]`, ia: !['grafo', 'regra', 'nenhum'].includes(s.decidedBy) })),
    };
  });
  const queueRows = queue.filter((q) => q.status === 'Na fila' || q.status === 'Rodando' || q.status === 'Em espera').map((q) => ({
    id: q.id, tipo: q.tipo === 'jornada' ? 'Jornada' : q.tipo, tipoK: q.tipo, obj: q.objetivo ?? q.tipo, plat: ctx.config.alvos[q.alvo]?.appium?.platform ?? 'web', alvo: q.alvo.startsWith('bs-') ? 'bs' : 'local', device: q.alvo,
    status: q.status, passos: q.etapas?.length ?? 1, done: q.etapa ?? 0, calls: 0, custo: 0, dur: 0, inicio: q.criadoEm, autor: q.autor, extra: true, log: [],
    ...(q.status === 'Em espera' || q.pausarApos ? { espera: { ate: q.retomarEm ?? null, motivo: q.motivoEspera ?? '', pausarApos: !!q.pausarApos } } : {}),
    ...(q.etapas ? { etapas: q.etapas, historico: q.historico ?? [] } : {}),
  }));

  const findings = await ctx.db.list<Finding & { status?: string; at?: number }>('findings');
  const plats = new Map(screens.map((s) => [s.id, s.platform]));
  const fails = findings.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).map((f) => ({
    id: f.id, t: f.detail, causa: (f as { causaProvavel?: string }).causaProvavel, tela: screens.find((s) => s.id === f.screenId)?.name ?? '–', sev: SEV[f.kind], n: f.occurrences,
    sit: f.status === 'bug' ? 'Bug aberto' : f.status === 'descartada' ? 'Descartada' : 'Nova', plat: plats.get(f.screenId ?? '') ?? 'web', kind: f.kind,
  }));

  // Custos: linhas agregadas por dia × plataforma × jornada; a interface filtra e soma
  const runJourney = new Map(runsRaw.map((r) => [r.runId, r.journey]));
  const runSteps = new Map(runsRaw.map((r) => [r.runId, { steps: r.steps.length, ai: r.steps.filter((s) => !['grafo', 'regra', 'nenhum'].includes(s.decidedBy)).length }]));
  const agg = new Map<string, { d: string; plat: string; jor: string; device: number; ia: number; runs: Set<string>; calls: number }>();
  for (const e of ledger) {
    const d = new Date(e.at - 3 * 3_600_000).toISOString().slice(0, 10);
    const jor = slug(e.journey ?? runJourney.get(e.runId ?? '') ?? 'sem jornada');
    const k = `${d}|${e.platform ?? ''}|${jor}`;
    if (!agg.has(k)) agg.set(k, { d, plat: e.platform ?? '', jor, device: 0, ia: 0, runs: new Set(), calls: 0 });
    const a = agg.get(k)!;
    if (e.kind === 'ia') { a.ia += e.usd; a.calls++; } else a.device += e.usd;
    if (e.runId) a.runs.add(e.runId);
  }
  const costRows = [...agg.values()].map((a) => {
    let steps = 0, aiSteps = 0;
    for (const r of a.runs) { const s = runSteps.get(r); if (s) { steps += s.steps; aiSteps += s.ai; } }
    return { d: a.d, plat: a.plat, jor: a.jor, device: a.device, ia: a.ia, execs: a.runs.size, calls: a.calls, steps, aiSteps };
  });
  const journeyNames = [...new Set([...ctx.config.jornadas.map((j) => j.nome), ...screens.map((s) => s.journey).filter(Boolean) as string[]])];
  const journeys = journeyNames.map((n) => ({ id: slug(n), n, telas: screens.filter((s) => s.journey === n).length }));
  const byTask = await ctx.ledger.byTask({ from: now - 90 * 86_400_000 });
  const byTaskRows = byTask.map((t) => ({ task: t.task, calls: t.calls, usd: t.usd, tiers: t.byTier }));
  const byMonth = await ctx.ledger.byMonth({}, ctx.config.custos.orcamentoMensalUsd);

  const alvos = Object.entries(ctx.config.alvos).map(([k, t]) => ({ id: k, plat: t.tipo === 'playwright' ? 'web' : t.appium!.platform, bs: k.startsWith('bs-') || !!t.appium?.browserstack || !!t.playwright?.browserstack }));
  const cfg = {
    teto: ctx.config.ia.teto.monthlyUsd, tetoDia: ctx.config.ia.teto.dailyUsd,
    blocked: [ctx.safety.cfg.blockedLabels.source],
    allowed: ctx.safety.cfg.allowedFlows.map((f) => `${f.id}: ${f.description} (até R$ ${f.maxAmountBrl.toFixed(2)})`),
    circuitoAberto: ctx.gateway?.circuitOpen ?? false, iaLigada: !!ctx.gateway && !ctx.config.ia.desligada,
    modoPadrao: ctx.config.ia.modoPadrao ?? 'economico', tetoPorExecucao: ctx.config.ia.tetoPorExecucaoUsd ?? 0.5,
  };
  const caches = {
    ia: { acertos: metrics.cacheIa.memoria + metrics.cacheIa.banco, faltas: metrics.cacheIa.falta },
    reconhecimento: { acertos: metrics.reconhecimento.hash ?? 0, faltas: Object.entries(metrics.reconhecimento).filter(([k]) => k !== 'hash' && k !== 'assinaturaConhecida').reduce((a, [, v]) => a + v, 0) },
    caminhos: { acertos: metrics.caminho.cache, faltas: metrics.caminho.calculado },
    painel: { acertos: metrics.painel.cache, faltas: metrics.painel.montado },
  };
  return { now, caches, map, elems, runs: [...queueRows, ...runs], queue: queueRows, fails, costRows, journeys, byTask: byTaskRows, byMonth, alvos, cfg };
}

export type { CostEntry };
