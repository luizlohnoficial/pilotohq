import YAML from 'yaml';
import { SELECTOR_TYPES, type Platform, type SelectorType, type Snapshot } from '../core/types.js';
import type { Db } from '../core/db.js';
import { shapeOf, tokensOf } from '../perception/normalize.js';
import { type MapStore, type Screen, type ScreenElement } from '../map/store.js';

/**
 * Importação de conhecimento de telas por CSV (AGT-301 a AGT-307).
 * 5 colunas obrigatórias, 12 opcionais. Dry-run, mapeamento YAML, upsert, conferência e exportação ida e volta.
 */

export const REQUIRED = ['tela_id', 'plataforma', 'elemento_id', 'seletor_tipo', 'seletor'] as const;
export const OPTIONAL = [
  'tela_nome', 'elemento_nome', 'tipo', 'seletor_reserva', 'texto_visivel', 'ancora', 'acao',
  'destino_tela_id', 'sinonimos', 'dado_exemplo', 'sensivel', 'bloqueado',
] as const;
export const COLUMNS = [...REQUIRED, ...OPTIONAL];

export type CsvRow = Record<string, string> & { __linha: string };

export interface LineReport {
  linha: number;
  nivel: 'erro' | 'aviso' | 'ok';
  mensagens: string[];
}

export interface ValidationReport {
  linhas: LineReport[];
  erros: number;
  avisos: number;
  ok: number;
  telas: number;
  elementos: number;
  colunasDesconhecidas: string[];
}

const TIPO_ROLE: Record<string, string> = {
  botao: 'button', 'botão': 'button', campo: 'textbox', texto: 'text', link: 'link', lista: 'list', item: 'listitem',
  teclado: 'keypad', switch: 'switch', checkbox: 'checkbox', imagem: 'img', titulo: 'heading', 'título': 'heading',
  radio: 'radio', aba: 'tab', opcao: 'option', menu: 'menuitem', selecao: 'combobox', progresso: 'progressbar', alerta: 'alert',
};
const ROLE_TIPO: Record<string, string> = Object.fromEntries(Object.entries(TIPO_ROLE).filter(([k]) => !/[ãéí]/.test(k)).map(([k, v]) => [v, k]));
const ACOES = new Set(['tocar', 'digitar', 'rolar', 'nenhuma', '']);
const PLATAFORMAS = new Set(['android', 'ios', 'web']);

export function parseBool(v: string | undefined): boolean {
  return /^(sim|s|true|1|yes|y|x)$/i.test((v ?? '').trim());
}

/** Lê CSV com BOM, separador ; ou , e aspas. */
export function parseCsv(text: string): { headers: string[]; rows: string[][] } {
  const t = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const firstLine = t.split('\n', 1)[0];
  const sep = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const out: string[][] = [];
  let row: string[] = [], field = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); out.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); out.push(row); }
  const nonEmpty = out.filter((r) => r.some((x) => x.trim()));
  const [h, ...rows] = nonEmpty;
  return { headers: (h ?? []).map((x) => x.trim()), rows };
}

export interface ColumnMapping {
  colunas?: Record<string, string>;
  valores?: Record<string, Record<string, string>>;
}

export function loadMapping(yamlText?: string): ColumnMapping {
  return yamlText ? (YAML.parse(yamlText) as ColumnMapping) ?? {} : {};
}

/** Aplica o mapeamento YAML (AGT-303) e devolve linhas com as colunas do agente. */
export function toRows(text: string, mapping: ColumnMapping = {}): { rows: CsvRow[]; unknown: string[]; missing: string[] } {
  const { headers, rows } = parseCsv(text);
  const mapped = headers.map((h) => mapping.colunas?.[h] ?? h.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '_'));
  const unknown = headers.filter((_, i) => !COLUMNS.includes(mapped[i] as (typeof COLUMNS)[number]));
  const missing = REQUIRED.filter((c) => !mapped.includes(c));
  const out = rows.map((r, idx) => {
    const rec: CsvRow = { __linha: String(idx + 2) };
    mapped.forEach((col, i) => {
      let v = (r[i] ?? '').trim();
      const vm = mapping.valores?.[col];
      if (vm && v in vm) v = vm[v];
      rec[col] = v;
    });
    if (rec.plataforma) rec.plataforma = rec.plataforma.toLowerCase();
    if (rec.seletor_tipo) rec.seletor_tipo = rec.seletor_tipo.toLowerCase();
    return rec;
  });
  return { rows: out, unknown, missing };
}

const PII = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b|\(?\d{2}\)?\s?9\d{4}-?\d{4}|\b\d{5,}-?\d\b/;

/** Dry-run (AGT-302): valida sem gravar nada. */
export function validateRows(rows: CsvRow[], existingScreenIds: Set<string> = new Set(), unknown: string[] = [], missing: string[] = []): ValidationReport {
  const report: ValidationReport = { linhas: [], erros: 0, avisos: 0, ok: 0, telas: 0, elementos: 0, colunasDesconhecidas: unknown };
  if (missing.length) {
    report.linhas.push({ linha: 1, nivel: 'erro', mensagens: [`colunas obrigatórias ausentes: ${missing.join(', ')}`] });
    report.erros++;
    return report;
  }
  const keys = new Set<string>();
  const screensInFile = new Set(rows.map((r) => `${r.plataforma}.${r.tela_id}`));
  for (const r of rows) {
    const errs: string[] = [], warns: string[] = [];
    for (const c of REQUIRED) if (!r[c]) errs.push(`${c} vazio`);
    if (r.plataforma && !PLATAFORMAS.has(r.plataforma)) errs.push(`plataforma inválida "${r.plataforma}" (use android, ios ou web)`);
    if (r.seletor_tipo && !SELECTOR_TYPES.includes(r.seletor_tipo as SelectorType)) errs.push(`seletor_tipo inválido "${r.seletor_tipo}"`);
    if (r.tela_id && !/^[a-z0-9_]+$/.test(r.tela_id)) errs.push('tela_id deve ter só letras minúsculas, números e _');
    const key = `${r.tela_id}|${r.plataforma}|${r.elemento_id}`;
    if (keys.has(key)) errs.push(`elemento repetido (${r.tela_id} / ${r.plataforma} / ${r.elemento_id})`);
    keys.add(key);
    if (r.tipo && !TIPO_ROLE[r.tipo.toLowerCase()]) warns.push(`tipo desconhecido "${r.tipo}"; será tratado como texto`);
    if (r.acao && !ACOES.has(r.acao.toLowerCase())) errs.push(`acao inválida "${r.acao}" (tocar, digitar, rolar, nenhuma)`);
    if (r.destino_tela_id && !screensInFile.has(`${r.plataforma}.${r.destino_tela_id}`) && !existingScreenIds.has(`${r.plataforma}.${r.destino_tela_id}`)) {
      warns.push(`destino_tela_id "${r.destino_tela_id}" não existe no arquivo nem no mapa`);
    }
    if (parseBool(r.sensivel) && r.dado_exemplo && PII.test(r.dado_exemplo)) errs.push('dado_exemplo parece dado pessoal real em campo sensível; use um marcador como {cpf_massa}');
    if (parseBool(r.bloqueado) && r.acao && r.acao !== 'nenhuma') warns.push('elemento bloqueado com ação preenchida: a ação será ignorada');
    if (parseBool(r.ancora) && !r.texto_visivel) warns.push('âncora sem texto_visivel não ajuda o reconhecimento');
    if (r.seletor_tipo === 'xpath' && !r.seletor_reserva) warns.push('xpath é frágil; informe um seletor_reserva');
    const nivel = errs.length ? 'erro' : warns.length ? 'aviso' : 'ok';
    report.linhas.push({ linha: Number(r.__linha), nivel, mensagens: [...errs, ...warns] });
    report[nivel === 'erro' ? 'erros' : nivel === 'aviso' ? 'avisos' : 'ok']++;
  }
  report.telas = screensInFile.size;
  report.elementos = rows.length;
  return report;
}

function parseSelector(v: string, fallbackType: SelectorType): { type: SelectorType; value: string } | undefined {
  if (!v) return undefined;
  const m = v.match(/^([a-z_]+)=(.+)$/);
  if (m && SELECTOR_TYPES.includes(m[1] as SelectorType)) return { type: m[1] as SelectorType, value: m[2] };
  return { type: fallbackType, value: v };
}

export interface ImportResult {
  telasCriadas: number;
  telasAtualizadas: number;
  elementosCriados: number;
  elementosAtualizados: number;
  transicoes: number;
  ignoradas: number;
}

/** Importa com upsert (AGT-304). Linhas com erro são ignoradas. Grava histórico da importação. */
export async function importRows(store: MapStore, db: Db, rows: CsvRow[], report: ValidationReport, user: string, fileName = 'import.csv'): Promise<ImportResult> {
  const bad = new Set(report.linhas.filter((l) => l.nivel === 'erro').map((l) => l.linha));
  const res: ImportResult = { telasCriadas: 0, telasAtualizadas: 0, elementosCriados: 0, elementosAtualizados: 0, transicoes: 0, ignoradas: bad.size };
  const groups = new Map<string, CsvRow[]>();
  for (const r of rows) {
    if (bad.has(Number(r.__linha))) continue;
    const id = `${r.plataforma}.${r.tela_id}`;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(r);
  }
  for (const [id, list] of groups) {
    let screen = await store.get(id);
    const isNew = !screen;
    if (!screen) {
      screen = {
        id, name: list.find((r) => r.tela_nome)?.tela_nome || list[0].tela_id, platform: list[0].plataforma as Platform,
        signature: `csv:${id}`, tokens: [], title: '', tags: [], anchors: [], elements: [], source: 'csv', visits: 0, updatedAt: Date.now(),
      };
      res.telasCriadas++;
    } else {
      res.telasAtualizadas++;
      const nome = list.find((r) => r.tela_nome)?.tela_nome;
      if (nome) screen.name = nome;
    }
    for (const r of list) {
      const role = TIPO_ROLE[(r.tipo || '').toLowerCase()] ?? 'text';
      const el: ScreenElement = {
        id: r.elemento_id,
        name: r.elemento_nome || r.texto_visivel || r.elemento_id,
        role,
        label: r.texto_visivel || '',
        shape: r.texto_visivel ? shapeOf(r.texto_visivel) : undefined,
        selector: { type: r.seletor_tipo as SelectorType, value: r.seletor },
        fallback: parseSelector(r.seletor_reserva, 'text'),
        editable: role === 'textbox' || r.acao === 'digitar',
        clickable: ['button', 'link', 'switch', 'checkbox', 'keypad', 'radio', 'tab', 'option', 'menuitem', 'combobox'].includes(role) || r.acao === 'tocar',
        action: parseBool(r.bloqueado) ? undefined : r.acao || undefined,
        targetScreenId: r.destino_tela_id ? `${r.plataforma}.${r.destino_tela_id}` : undefined,
        synonyms: r.sinonimos ? r.sinonimos.split('|').map((s) => s.trim()).filter(Boolean) : [],
        sample: r.dado_exemplo || undefined,
        sensitive: parseBool(r.sensivel),
        blocked: parseBool(r.bloqueado),
        source: 'csv',
      };
      const idx = screen.elements.findIndex((e) => e.id === el.id);
      if (idx >= 0) {
        const cur = screen.elements[idx];
        // Sem nome nem texto no CSV, o nome é o id só por falta de outro: mantém o que já estava no mapa.
        const merged: ScreenElement = { ...cur, ...el, name: r.elemento_nome || r.texto_visivel ? el.name : cur.name, source: cur.source, keypad: cur.keypad, csvStatus: cur.csvStatus, editable: cur.editable || el.editable, clickable: cur.clickable || el.clickable };
        if (fingerprint(merged) !== fingerprint(cur)) res.elementosAtualizados++;
        screen.elements[idx] = merged;
      } else { screen.elements.push(el); res.elementosCriados++; }
      if (parseBool(r.ancora) && r.texto_visivel && !screen.anchors.includes(r.texto_visivel)) screen.anchors.push(r.texto_visivel);
      if (el.blocked && !screen.tags.includes('sensivel')) screen.tags.push('sensivel');
      if (el.targetScreenId && el.clickable) {
        await store.addTransition(id, el.id, el.targetScreenId, 'tap', 0);
        res.transicoes++;
      }
    }
    if (screen.source === 'csv' && isNew) {
      // tokens a partir do CSV para o Jaccard enquanto o crawler não confirma a tela
      screen.tokens = tokensOf(screen.elements.filter((e) => e.label).map((e) => ({
        key: e.id, role: e.role, label: e.label, shape: e.shape ?? e.label, editable: e.editable, clickable: e.clickable, heading: e.role === 'heading', selector: e.selector,
      })), '');
    }
    await store.save(screen);
  }
  await db.put('imports', `${Date.now()}`, { at: Date.now(), user, fileName, ...res, erros: report.erros, avisos: report.avisos });
  return res;
}

/**
 * Conferência no device (AGT-306): compara o que o CSV diz com o que a tela mostra.
 * Marca cada elemento como confirmado, divergente ou não encontrado, e adiciona os novos.
 */
export function reconcile(screen: Screen, snap: Snapshot): Record<string, number> {
  const counts: Record<string, number> = { confirmado: 0, divergente: 0, novo: 0, nao_encontrado: 0 };
  const matched = new Set<string>();
  for (const e of screen.elements) {
    if (e.source !== 'csv') continue;
    const bySelector = snap.elements.find((u) => sameSelector(u.selector, e.selector) || (u.fallback && sameSelector(u.fallback, e.selector)) || (e.selector.type !== 'xpath' && (u.label === e.selector.value)));
    const byLabel = !bySelector && e.label ? snap.elements.find((u) => u.label === e.label || u.shape === e.shape) : undefined;
    if (bySelector) { e.csvStatus = 'confirmado'; matched.add(bySelector.key); }
    else if (byLabel) { e.csvStatus = 'divergente'; matched.add(byLabel.key); }
    else e.csvStatus = 'nao_encontrado';
    counts[e.csvStatus]++;
  }
  for (const u of snap.elements) {
    if (matched.has(u.key) || screen.elements.some((e) => e.id === u.key)) continue;
    if (!u.clickable && !u.editable) continue;
    screen.elements.push({
      id: u.key, name: u.label || u.shape, role: u.role, label: u.label, shape: u.shape, selector: u.selector, fallback: u.fallback,
      editable: u.editable, clickable: u.clickable, synonyms: [], sensitive: false, blocked: false, keypad: u.keypad, source: 'crawler', csvStatus: 'novo',
    });
    counts.novo++;
  }
  return counts;
}

function fingerprint(e: ScreenElement): string {
  const { csvStatus, keypad, source, shape, ...rest } = e;
  void csvStatus; void keypad; void source; void shape;
  const r = rest as Record<string, unknown>;
  return JSON.stringify(Object.keys(r).sort().filter((k) => r[k] !== undefined && !(Array.isArray(r[k]) && (r[k] as unknown[]).length === 0)).map((k) => [k, r[k]]));
}

function sameSelector(a: { type: string; value: string }, b: { type: string; value: string }) {
  if (a.value === b.value && a.type === b.type) return true;
  // role|rótulo (web) vs texto
  return a.type === 'role' && a.value.split('|').slice(1).join('|') === b.value;
}

function esc(v: string): string {
  return /[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Exportação ida e volta (AGT-307): reimportar o resultado não muda nada. */
export function exportCsv(screens: Screen[]): string {
  const lines = [COLUMNS.join(';')];
  for (const s of [...screens].sort((a, b) => a.id.localeCompare(b.id))) {
    const telaId = s.id.slice(s.platform.length + 1);
    for (const e of s.elements) {
      const fb = e.fallback ? `${e.fallback.type}=${e.fallback.value}` : '';
      const row: Record<string, string> = {
        tela_id: telaId, plataforma: s.platform, elemento_id: e.id, seletor_tipo: e.selector.type, seletor: e.selector.value,
        tela_nome: s.name, elemento_nome: e.name, tipo: ROLE_TIPO[e.role] ?? 'texto', seletor_reserva: fb, texto_visivel: e.label,
        ancora: s.anchors.includes(e.label) && e.label ? 'sim' : 'nao', acao: e.action ?? '', destino_tela_id: e.targetScreenId ? e.targetScreenId.slice(s.platform.length + 1) : '',
        sinonimos: e.synonyms.join('|'), dado_exemplo: e.sample ?? '', sensivel: e.sensitive ? 'sim' : 'nao', bloqueado: e.blocked ? 'sim' : 'nao',
      };
      lines.push(COLUMNS.map((c) => esc(row[c] ?? '')).join(';'));
    }
  }
  return lines.join('\n') + '\n';
}
