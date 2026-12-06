import YAML from 'yaml';
import type { AgentConfig, JourneyRule } from './config.js';
import { journeyFor } from './config.js';
import { parseCsv } from '../knowledge/csv.js';
import { parseEspera } from '../agent/espera.js';
import { slug } from '../map/store.js';
import type { MapStore } from '../map/store.js';
import type { Db } from './db.js';

/**
 * Gestão de jornadas: cadastro, edição, exclusão, importação e exportação.
 * Uma jornada agrupa telas (escolhidas a dedo ou por regra) e objetivos de teste.
 * Custos, mapa e execuções são organizados por jornada.
 */

export const CRITICIDADES = ['alta', 'media', 'baixa'] as const;
export const JOURNEY_COLUMNS = ['nome', 'descricao', 'criticidade', 'dono', 'regra_telas', 'telas_fixas', 'objetivos', 'encadeada'] as const;

export function journeyId(j: JourneyRule): string {
  return j.id || slug(j.nome);
}

/** Dá id a quem não tem e limpa campos vazios. */
export function normalizeJourney(j: Partial<JourneyRule>): JourneyRule {
  const nome = String(j.nome ?? '').trim();
  const crit = String(j.criticidade ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const out: JourneyRule = {
    id: j.id?.trim() || slug(nome),
    nome,
    descricao: j.descricao?.trim() || undefined,
    criticidade: (CRITICIDADES as readonly string[]).includes(crit) ? (crit as JourneyRule['criticidade']) : undefined,
    dono: j.dono?.trim() || undefined,
    telas: j.telas?.trim() || undefined,
    telasFixas: [...new Set((j.telasFixas ?? []).map((x) => x.trim()).filter(Boolean))],
    objetivos: (j.objetivos ?? []).map((x) => x.trim()).filter(Boolean),
    encadeada: j.encadeada === true || String(j.encadeada).toLowerCase() === 'sim' || String(j.encadeada) === 'true' ? true : undefined,
  };
  if (!out.telasFixas!.length) delete out.telasFixas;
  if (!out.objetivos!.length) delete out.objetivos;
  for (const k of Object.keys(out) as (keyof JourneyRule)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** Validação da lista inteira. Devolve a mensagem de erro ou null. */
export function validateJourneys(list: unknown): string | null {
  if (!Array.isArray(list)) return 'Jornadas: envie uma lista';
  const names = new Set<string>(), ids = new Set<string>();
  for (const raw of list as Partial<JourneyRule>[]) {
    const j = normalizeJourney(raw);
    if (!j.nome) return 'Jornada sem nome';
    if (j.nome.length > 60) return `Nome longo demais: ${j.nome.slice(0, 30)}…`;
    const key = j.nome.toLowerCase();
    if (names.has(key)) return `Jornada repetida: ${j.nome}`;
    if (ids.has(j.id!)) return `Identificador repetido: ${j.id}`;
    names.add(key); ids.add(j.id!);
    if (j.telas) { try { new RegExp(j.telas, 'i'); } catch { return `Regra de telas inválida em "${j.nome}": ${j.telas}`; } }
    if (!j.telas && !j.telasFixas?.length) return `"${j.nome}" precisa de uma regra ou de telas escolhidas`;
    if (raw.criticidade && !j.criticidade) return `Criticidade inválida em "${j.nome}" (use alta, media ou baixa)`;
    for (const o of j.objetivos ?? []) { try { parseEspera(o); } catch (e) { return `"${j.nome}": ${(e as Error).message}`; } }
  }
  return null;
}

/** Lê jornadas de CSV (; ou ,), JSON (lista) ou YAML (lista). */
export function parseJourneys(text: string): { jornadas: JourneyRule[]; formato: 'csv' | 'json' | 'yaml' } {
  const t = text.replace(/^﻿/, '').trim();
  if (t.startsWith('[') || t.startsWith('{')) {
    const j = JSON.parse(t) as unknown;
    const list = Array.isArray(j) ? j : (j as { jornadas?: unknown[] }).jornadas ?? [];
    return { jornadas: (list as Partial<JourneyRule>[]).map(normalizeJourney), formato: 'json' };
  }
  if (/^(-\s+nome:|jornadas:)/m.test(t)) {
    const y = YAML.parse(t) as unknown;
    const list = Array.isArray(y) ? y : (y as { jornadas?: unknown[] }).jornadas ?? [];
    return { jornadas: (list as Partial<JourneyRule>[]).map(normalizeJourney), formato: 'yaml' };
  }
  const { headers, rows } = parseCsv(t);
  const cols = headers.map((h) => h.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '_'));
  if (!cols.includes('nome')) throw new Error('CSV de jornadas precisa da coluna "nome"');
  const get = (r: string[], c: string) => { const i = cols.indexOf(c); return i >= 0 ? (r[i] ?? '').trim() : ''; };
  const list = rows.map((r) => normalizeJourney({
    nome: get(r, 'nome'), descricao: get(r, 'descricao'), criticidade: get(r, 'criticidade') as JourneyRule['criticidade'], dono: get(r, 'dono'),
    telas: get(r, 'regra_telas') || get(r, 'regra') || get(r, 'telas'),
    telasFixas: get(r, 'telas_fixas').split('|'), objetivos: get(r, 'objetivos').split('|'), encadeada: /^(sim|true|1)$/i.test(get(r, 'encadeada')),
  }));
  return { jornadas: list, formato: 'csv' };
}

export function journeysToCsv(list: JourneyRule[]): string {
  const esc = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [JOURNEY_COLUMNS.join(';')];
  for (const j of list) {
    lines.push([j.nome, j.descricao ?? '', j.criticidade ?? '', j.dono ?? '', j.telas ?? '', (j.telasFixas ?? []).join('|'), (j.objetivos ?? []).join('|'), j.encadeada ? 'sim' : ''].map(esc).join(';'));
  }
  return lines.join('\n') + '\n';
}

export interface MergeResult { jornadas: JourneyRule[]; novas: string[]; atualizadas: string[]; removidas: string[] }

/** Mesclar: atualiza pelo nome (ou id) e mantém as outras. Substituir: a lista importada vira a lista inteira. */
export function mergeJourneys(current: JourneyRule[], incoming: JourneyRule[], modo: 'mesclar' | 'substituir'): MergeResult {
  const res: MergeResult = { jornadas: [], novas: [], atualizadas: [], removidas: [] };
  const key = (j: JourneyRule) => j.nome.toLowerCase();
  const byKey = new Map(current.map((j) => [key(j), j]));
  const byId = new Map(current.map((j) => [journeyId(j), j]));
  const out = modo === 'substituir' ? [] : current.map((j) => ({ ...j }));
  for (const inc of incoming) {
    const prev = byKey.get(key(inc)) ?? byId.get(journeyId(inc));
    if (prev) {
      const merged = { ...inc, id: journeyId(prev) };
      const idx = out.findIndex((x) => journeyId(x) === journeyId(prev));
      if (idx >= 0) out[idx] = merged; else out.push(merged);
      if (JSON.stringify(normalizeJourney(prev)) !== JSON.stringify(normalizeJourney(merged))) res.atualizadas.push(inc.nome);
    } else {
      out.push(inc);
      res.novas.push(inc.nome);
    }
  }
  if (modo === 'substituir') {
    const kept = new Set(out.map((j) => journeyId(j)));
    res.removidas = current.filter((j) => !kept.has(journeyId(j))).map((j) => j.nome);
  }
  res.jornadas = out;
  return res;
}

/**
 * Reaplica as jornadas a todas as telas do mapa depois de uma mudança.
 * Tela sem regra que case mantém a jornada herdada do caminho, se ela ainda existir.
 */
export async function reassignScreens(store: MapStore, cfg: AgentConfig): Promise<number> {
  const names = new Set(cfg.jornadas.map((j) => j.nome));
  let changed = 0;
  for (const s of await store.screens()) {
    const next = journeyFor(cfg, s.id, s.name) ?? (s.journey && names.has(s.journey) ? s.journey : undefined);
    if (next !== s.journey) { s.journey = next; await store.save(s); changed++; }
  }
  return changed;
}

/** Jornada renomeada: o histórico de custos e execuções acompanha o nome novo. */
export async function renameJourneyHistory(db: Db, from: string, to: string): Promise<number> {
  let n = 0;
  for (const col of ['cost_ledger', 'runs']) {
    for (const doc of await db.list<{ id?: string; runId?: string; journey?: string }>(col)) {
      if (doc.journey !== from) continue;
      const id = col === 'runs' ? doc.runId : doc.id;
      if (!id) continue;
      await db.put(col, id, { ...doc, journey: to });
      n++;
    }
  }
  return n;
}
