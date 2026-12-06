import { randomUUID } from 'node:crypto';
import type { Db } from '../core/db.js';
import type { Platform } from '../core/types.js';

/** Registro de custos (AGT-1001 a AGT-1007). Cada centavo tem execução, jornada e plataforma. */

export interface CostEntry {
  id: string;
  at: number;
  kind: 'ia' | 'device' | 'infra';
  usd: number;
  runId?: string;
  journey?: string;
  platform?: Platform;
  target?: string;
  task?: string;
  model?: string;
  tier?: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  minutes?: number;
}

export interface DeviceRate {
  /** Plano mensal por paralelo (BrowserStack) */
  monthlyPerParallel?: number;
  parallels?: number;
  /** Minutos úteis por mês por paralelo (ex.: 22 dias × 8 h × 60 × 60% de uso) */
  usableMinutesPerParallel?: number;
  /** Ou um custo fixo por minuto (devices locais: depreciação + energia) */
  perMinute?: number;
}

export function ratePerMinute(r: DeviceRate): number {
  if (r.perMinute !== undefined) return r.perMinute;
  const monthly = (r.monthlyPerParallel ?? 0) * (r.parallels ?? 1);
  const minutes = (r.usableMinutesPerParallel ?? 22 * 8 * 60 * 0.6) * (r.parallels ?? 1);
  return minutes ? monthly / minutes : 0;
}

export interface CostFilter {
  from?: number;
  to?: number;
  journey?: string;
  platform?: Platform;
  kind?: CostEntry['kind'];
}

const C = 'cost_ledger';
const DAY = 86_400_000;

export class Ledger {
  // Cache em memória: o gateway consulta o gasto do dia a cada chamada de IA. Recarrega a cada 60 s
  // para enxergar o que outros processos (CLI, pipeline) gravaram no mesmo banco.
  private cache: CostEntry[] | null = null;
  private loadedAt = 0;
  constructor(private db: Db, private ttlMs = 60_000) {}

  /** Força reler do banco (ex.: depois de renomear uma jornada no histórico). */
  invalidate() { this.cache = null; }

  private async all(): Promise<CostEntry[]> {
    if (!this.cache || Date.now() - this.loadedAt > this.ttlMs) {
      this.cache = await this.db.list<CostEntry>(C);
      this.loadedAt = Date.now();
    }
    return this.cache;
  }

  async record(e: Omit<CostEntry, 'id' | 'at'> & { at?: number }): Promise<CostEntry> {
    const entry: CostEntry = { id: randomUUID(), at: e.at ?? Date.now(), ...e };
    await this.db.put(C, entry.id, entry);
    this.cache?.push(entry);
    return entry;
  }

  async entries(f: CostFilter = {}): Promise<CostEntry[]> {
    return (await this.all()).filter((e) =>
      (f.from === undefined || e.at >= f.from) && (f.to === undefined || e.at < f.to) &&
      (!f.journey || e.journey === f.journey) && (!f.platform || e.platform === f.platform) && (!f.kind || e.kind === f.kind));
  }

  async spent(kind: CostEntry['kind'], from: number): Promise<number> {
    return (await this.entries({ kind, from })).reduce((s, e) => s + e.usd, 0);
  }

  async byDay(f: CostFilter = {}, tzOffsetMin = -180): Promise<{ day: string; ia: number; device: number; infra: number }[]> {
    const rows = new Map<string, { day: string; ia: number; device: number; infra: number }>();
    for (const e of await this.entries(f)) {
      const day = new Date(e.at + tzOffsetMin * 60_000).toISOString().slice(0, 10);
      if (!rows.has(day)) rows.set(day, { day, ia: 0, device: 0, infra: 0 });
      rows.get(day)![e.kind] += e.usd;
    }
    return [...rows.values()].sort((a, b) => a.day.localeCompare(b.day));
  }

  async byMonth(f: CostFilter = {}, budgetUsd?: number) {
    const m = new Map<string, { month: string; ia: number; device: number; infra: number; total: number; budget?: number; runs: Set<string> }>();
    for (const e of await this.entries(f)) {
      const month = new Date(e.at - 3 * 3_600_000).toISOString().slice(0, 7);
      if (!m.has(month)) m.set(month, { month, ia: 0, device: 0, infra: 0, total: 0, budget: budgetUsd, runs: new Set() });
      const r = m.get(month)!;
      r[e.kind] += e.usd;
      r.total += e.usd;
      if (e.runId) r.runs.add(e.runId);
    }
    return [...m.values()].sort((a, b) => a.month.localeCompare(b.month)).map(({ runs, ...r }) => ({ ...r, runs: runs.size, perRun: runs.size ? r.total / runs.size : 0 }));
  }

  /** Custo por jornada mapeada (AGT-1003): total, execuções e custo médio por teste. */
  async byJourney(f: CostFilter = {}) {
    const m = new Map<string, { journey: string; ia: number; device: number; infra: number; total: number; runs: Set<string>; aiCalls: number }>();
    for (const e of await this.entries(f)) {
      const j = e.journey ?? '(sem jornada)';
      if (!m.has(j)) m.set(j, { journey: j, ia: 0, device: 0, infra: 0, total: 0, runs: new Set(), aiCalls: 0 });
      const r = m.get(j)!;
      r[e.kind] += e.usd;
      r.total += e.usd;
      if (e.runId) r.runs.add(e.runId);
      if (e.kind === 'ia') r.aiCalls++;
    }
    return [...m.values()]
      .map(({ runs, ...r }) => ({ ...r, runs: runs.size, perTest: runs.size ? r.total / runs.size : 0 }))
      .sort((a, b) => b.total - a.total);
  }

  async byTask(f: CostFilter = {}) {
    const m = new Map<string, { task: string; calls: number; usd: number; inputTokens: number; outputTokens: number; cachedTokens: number; byTier: Record<string, number> }>();
    for (const e of await this.entries({ ...f, kind: 'ia' })) {
      const t = e.task ?? '?';
      if (!m.has(t)) m.set(t, { task: t, calls: 0, usd: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, byTier: {} });
      const r = m.get(t)!;
      r.calls++; r.usd += e.usd;
      r.inputTokens += e.inputTokens ?? 0; r.outputTokens += e.outputTokens ?? 0; r.cachedTokens += e.cachedTokens ?? 0;
      r.byTier[e.tier ?? '?'] = (r.byTier[e.tier ?? '?'] ?? 0) + 1;
    }
    return [...m.values()].sort((a, b) => b.usd - a.usd);
  }

  async summary(days = 30, f: CostFilter = {}) {
    const from = Date.now() - days * DAY;
    const list = await this.entries({ ...f, from });
    const runs = new Set(list.map((e) => e.runId).filter(Boolean));
    const total = list.reduce((s, e) => s + e.usd, 0);
    const ia = list.filter((e) => e.kind === 'ia').reduce((s, e) => s + e.usd, 0);
    return { days, total, ia, device: total - ia - list.filter((e) => e.kind === 'infra').reduce((s, e) => s + e.usd, 0), runs: runs.size, perTest: runs.size ? total / runs.size : 0 };
  }

  static toCsv(entries: CostEntry[]): string {
    const cols: (keyof CostEntry)[] = ['at', 'kind', 'usd', 'runId', 'journey', 'platform', 'target', 'task', 'model', 'tier', 'inputTokens', 'outputTokens', 'cachedTokens', 'minutes'];
    const esc = (v: unknown) => {
      if (v === undefined || v === null) return '';
      const s = typeof v === 'number' ? String(v) : String(v);
      return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = entries.sort((a, b) => a.at - b.at).map((e) => cols.map((c) => (c === 'at' ? new Date(e.at).toISOString() : esc(e[c]))).join(';'));
    return [cols.join(';'), ...lines].join('\n');
  }
}
