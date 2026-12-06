import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentContext } from '../agent/factory.js';
import type { Db } from '../core/db.js';
import { AgentError, type Platform } from '../core/types.js';
import { diffAnalyses, prComment, type CodeDiff } from './diff.js';
import { analyzeFlutter, type CodeAnalysis } from './flutter.js';
import { learnInto, reconcile, type Reconciliation } from './reconcile.js';
import { changedFiles, checkout, exportTree, type CodeRepoConfig } from './repo.js';
import { semValor } from './secrets.js';

export type { CodeRepoConfig } from './repo.js';

/** O que fica no banco (coleção "codigo"): sem valor de segredo e sem trecho de código. */
export interface CodeReport extends Omit<CodeAnalysis, 'segredos' | 'raiz'> {
  id: string;
  origem: string;
  commit?: string;
  branch?: string;
  duracaoMs: number;
  segredos: { arquivo: string; linha: number; tipo: string; trecho: string }[];
  conciliacao: Reconciliation[];
  telasAtualizadasNoMapa: number;
  /** Sempre falso: o mapeamento pelo código não chama IA. */
  iaUsada: false;
  autor?: string;
}

export interface CodeRunOptions { plataformas?: Platform[]; caminho?: string; autor?: string }

export function repoConfig(ctx: AgentContext, caminho?: string): CodeRepoConfig {
  if (caminho) return { tipo: 'local', caminho };
  const c = ctx.config.codigo;
  if (!c) throw new AgentError('REPOSITORIO', 'Repositório do app não configurado: preencha em Configurações › Código do app.');
  return c;
}

/** AGT-1701 a 1708 em sequência: baixar, ler, conciliar, aprender e guardar o relatório. */
export async function runCodeMapping(ctx: AgentContext, opts: CodeRunOptions = {}): Promise<CodeReport> {
  const t0 = Date.now();
  const cfg = repoConfig(ctx, opts.caminho);
  const work = join(ctx.config.pastaTrabalho ?? '.agente', 'codigo');
  const co = await checkout(cfg, work);
  const analysis = analyzeFlutter(co.appDir);
  const screens = await ctx.store.screens();
  const plataformas = opts.plataformas?.length ? opts.plataformas : (['android', 'ios'] as Platform[]);
  const conciliacao = plataformas.map((p) => reconcile(analysis, screens, p));
  // aprendizado no mapa
  let atualizadas = 0;
  const byClass = new Map(analysis.telas.map((t) => [t.classe, t]));
  for (const r of conciliacao) for (const t of r.telas) {
    if (t.estado !== 'confirmada' || !t.telaId) continue;
    const screen = await ctx.store.get(t.telaId);
    const c = byClass.get(t.classe);
    if (screen && c && learnInto(screen, c)) { await ctx.store.save(screen); atualizadas++; }
  }
  const { segredos, raiz: _raiz, ...rest } = analysis;
  const report: CodeReport = {
    ...rest, id: 'ultima', origem: co.origem, commit: co.commit, branch: co.branch, duracaoMs: Date.now() - t0,
    segredos: segredos.map(semValor), conciliacao, telasAtualizadasNoMapa: atualizadas, iaUsada: false, autor: opts.autor,
  };
  await ctx.db.put('codigo', 'ultima', report);
  if (co.commit) await ctx.db.put('codigo', `commit-${co.commit}`, { ...report, id: `commit-${co.commit}` });
  ctx.events.emit('evento', { tipo: 'codigo.analisado', telas: report.telas.length, commit: co.commit });
  return report;
}

export async function lastReport(ctx: AgentContext): Promise<CodeReport | undefined> {
  return ctx.db.get<CodeReport>('codigo', 'ultima');
}

/** AGT-1709: telas afetadas entre dois commits de um checkout local (pipeline de PR). */
export async function runCodeDiff(dir: string, base: string, head: string, pastaApp = ''): Promise<{ diff: CodeDiff; comentario: string }> {
  const tmp = mkdtempSync(join(tmpdir(), 'pilothq-diff-'));
  try {
    await exportTree(dir, base, join(tmp, 'antes'));
    await exportTree(dir, head, join(tmp, 'depois'));
    const antes = analyzeFlutter(join(tmp, 'antes', pastaApp));
    const depois = analyzeFlutter(join(tmp, 'depois', pastaApp));
    const diff = diffAnalyses(antes, depois, await changedFiles(dir, base, head));
    return { diff, comentario: prComment(diff) };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

/** Rótulos que o crawler deve tentar primeiro (caminho até telas que só existem no código). */
export async function crawlerHints(db: Db, platform: Platform): Promise<string[]> {
  const r = await db.get<CodeReport>('codigo', 'ultima').catch(() => undefined);
  return r?.conciliacao.find((c) => c.plataforma === platform)?.preferirRotulos ?? [];
}
