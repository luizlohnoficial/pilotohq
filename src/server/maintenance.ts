import { existsSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { AgentContext } from '../agent/factory.js';
import type { Finding } from '../core/types.js';

/**
 * Retenção (AGT-407 e AGT-1105): apaga prompts auditados, capturas de evidência e cache de IA
 * mais velhos que o prazo da política, e registra o próprio job na auditoria.
 */
export interface MaintenanceResult { prompts: number; evidencias: number; cache: number; at: number }

const DAY = 86_400_000;

export async function runMaintenance(ctx: AgentContext, now = Date.now()): Promise<MaintenanceResult> {
  const lim = ctx.config.limites;
  const auditDays = lim.retencaoAuditoriaDias ?? 90;
  const evidenceDays = lim.retencaoEvidenciasDias ?? 30;
  const cacheDays = 30;
  let prompts = 0, evidencias = 0, cache = 0;

  for (const a of await ctx.db.list<{ id: string; at: number }>('ai_audit')) {
    if (a.id && a.at < now - auditDays * DAY) { await ctx.db.delete('ai_audit', a.id); prompts++; }
  }
  for (const f of await ctx.db.list<Finding & { at?: number; evidencia?: string }>('findings')) {
    if (f.evidencia && (f.at ?? 0) < now - evidenceDays * DAY) {
      if (existsSync(f.evidencia)) unlinkSync(f.evidencia);
      delete f.evidencia;
      await ctx.db.put('findings', f.id, f);
      evidencias++;
    }
  }
  for (const c of await ctx.db.list<{ key?: string; at: number }>('ai_cache')) {
    if (c.key && c.at < now - cacheDays * DAY) { await ctx.db.delete('ai_cache', c.key); cache++; }
  }
  const res = { prompts, evidencias, cache, at: now };
  const id = `${now}-${randomUUID().slice(0, 6)}`;
  await ctx.db.put('audit', id, { id, at: now, usuario: 'agente', perfil: 'admin', acao: 'manutencao.retencao', detalhe: { ...res, auditDays, evidenceDays } });
  await ctx.db.put('meta', 'ultima_manutencao', res);
  return res;
}
