import { readFileSync, existsSync } from 'node:fs';
import type { Db } from '../core/db.js';
import type { AgentConfig } from '../core/config.js';
import { AgentError, type Finding } from '../core/types.js';
import { Ledger } from '../costs/ledger.js';
import { safeLog } from '../ai/mask.js';

/** Bug no Azure Boards (AGT-605) e alertas no Teams (AGT-1006). */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function bugPayload(f: Finding & { tela?: string }, cfg: NonNullable<AgentConfig['azureBoards']>) {
  const steps = f.steps.map((a, i) => `<li>${i + 1}. ${esc(a.kind)} ${esc(safeLog(a.label ?? a.selector?.value ?? ''))}</li>`).join('');
  const repro = `<p><b>Encontrado pelo agente de testes com IA</b> (${esc(f.kind)}, ${f.occurrences} ocorrência(s)).</p>
<p>${esc(safeLog(f.detail))}</p>${(f as { causaProvavel?: string }).causaProvavel ? `<p><b>${esc(safeLog((f as { causaProvavel?: string }).causaProvavel!))}</b></p>` : ''}<ol>${steps}</ol>${f.tela ? `<pre>${esc(safeLog(f.tela))}</pre>` : ''}`;
  const ops: { op: 'add'; path: string; value: string }[] = [
    { op: 'add', path: '/fields/System.Title', value: `[Agente IA] ${f.kind.replace(/_/g, ' ')}: ${safeLog(f.detail).slice(0, 120)}` },
    { op: 'add', path: '/fields/Microsoft.VSTS.TCM.ReproSteps', value: repro },
    { op: 'add', path: '/fields/System.Tags', value: `agente-ia; ${f.kind}` },
  ];
  if (cfg.areaPath) ops.push({ op: 'add', path: '/fields/System.AreaPath', value: cfg.areaPath });
  return ops;
}

export async function createBug(f: Finding & { evidencia?: string }, cfg: NonNullable<AgentConfig['azureBoards']>): Promise<{ id: number; url: string }> {
  const base = `https://dev.azure.com/${cfg.organizacao}/${encodeURIComponent(cfg.projeto)}/_apis/wit`;
  const auth = `Basic ${Buffer.from(`:${cfg.pat}`).toString('base64')}`;
  const ops: { op: 'add'; path: string; value: unknown }[] = bugPayload(f, cfg);
  if (f.evidencia && existsSync(f.evidencia)) {
    const up = await fetch(`${base}/attachments?fileName=${f.id}.png&api-version=7.1`, {
      method: 'POST', headers: { authorization: auth, 'content-type': 'application/octet-stream' }, body: readFileSync(f.evidencia),
    });
    if (up.ok) ops.push({ op: 'add', path: '/relations/-', value: { rel: 'AttachedFile', url: ((await up.json()) as { url: string }).url } });
  }
  const r = await fetch(`${base}/workitems/$${encodeURIComponent(cfg.tipo ?? 'Bug')}?api-version=7.1`, {
    method: 'POST', headers: { authorization: auth, 'content-type': 'application/json-patch+json' }, body: JSON.stringify(ops),
  });
  if (!r.ok) throw new Error(`Azure Boards ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = (await r.json()) as { id: number; _links: { html: { href: string } } };
  return { id: j.id, url: j._links.html.href };
}

export async function notifyTeams(webhook: string | undefined, title: string, text: string): Promise<boolean> {
  if (!webhook) return false;
  const r = await fetch(webhook, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: { type: 'AdaptiveCard', version: '1.4', body: [{ type: 'TextBlock', weight: 'Bolder', text: title }, { type: 'TextBlock', wrap: true, text }] } }] }),
  }).catch(() => null);
  return !!r?.ok;
}

/** Alerta de orçamento em 80% e 100%, uma vez por mês (AGT-1006). */
export async function checkBudgetAlerts(db: Db, ledger: Ledger, cfg: AgentConfig, now = Date.now()): Promise<number[]> {
  const budget = cfg.custos.orcamentoMensalUsd;
  if (!budget) return [];
  const d = new Date(now);
  const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const spent = (await ledger.entries({ from: monthStart, to: now + 1 })).reduce((s, e) => s + e.usd, 0);
  const sent: number[] = [];
  for (const pct of [80, 100]) {
    if (spent < (budget * pct) / 100) continue;
    const id = `${month}-${pct}`;
    if (await db.get('budget_alerts', id)) continue;
    await db.put('budget_alerts', id, { id, at: now, spent, budget });
    const brl = cfg.custos.cambio ? ` (R$ ${(spent * cfg.custos.cambio).toFixed(2)})` : '';
    await notifyTeams(cfg.teams?.webhook, `Agente de testes: ${pct}% do orçamento de ${month}`, `Gasto no mês: US$ ${spent.toFixed(2)}${brl} de US$ ${budget.toFixed(2)}.`);
    sent.push(pct);
  }
  return sent;
}

/**
 * AGT-1709: comentário no PR do Azure Repos com as telas afetadas (API de threads do Git).
 * Usa o mesmo PAT do Azure Boards; precisa de permissão "Code (read & write)" para comentar.
 */
export async function commentOnPullRequest(cfg: NonNullable<AgentConfig['azureBoards']>, repositorio: string, prId: number, markdown: string, base = 'https://dev.azure.com'): Promise<{ threadId: number }> {
  if (!Number.isInteger(prId) || prId <= 0) throw new AgentError('AZURE', 'Número do PR inválido');
  const url = `${base}/${cfg.organizacao}/${encodeURIComponent(cfg.projeto)}/_apis/git/repositories/${encodeURIComponent(repositorio)}/pullRequests/${prId}/threads?api-version=7.1`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`:${cfg.pat}`).toString('base64')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ comments: [{ parentCommentId: 0, content: markdown, commentType: 1 }], status: 'active' }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new AgentError('AZURE', `Azure DevOps respondeu ${r.status} ao comentar no PR`);
  const j = (await r.json()) as { id: number };
  return { threadId: j.id };
}

/**
 * Para onde comentar o PR. Dentro do pipeline usa o token do próprio build (System.AccessToken,
 * mapeado como SYSTEM_ACCESSTOKEN) e a organização/projeto do pipeline: nenhum PAT guardado.
 * Fora dele, cai na configuração do Azure Boards.
 */
export function prTarget(cfg: AgentConfig['azureBoards'], env: NodeJS.ProcessEnv): NonNullable<AgentConfig['azureBoards']> | undefined {
  const org = env.SYSTEM_COLLECTIONURI?.match(/dev\.azure\.com\/([^/]+)/)?.[1] ?? env.SYSTEM_COLLECTIONURI?.match(/https:\/\/([^.]+)\.visualstudio\.com/)?.[1];
  if (env.SYSTEM_ACCESSTOKEN && org && env.SYSTEM_TEAMPROJECT) return { organizacao: org, projeto: env.SYSTEM_TEAMPROJECT, pat: env.SYSTEM_ACCESSTOKEN };
  return cfg;
}
