import { createHash } from 'node:crypto';
import type { Platform, RawNode, RawSnapshot, Selector, Snapshot, UiElement } from '../core/types.js';

/**
 * Normalizador (AGT-201). Transforma a árvore bruta em elementos estáveis:
 * - G2: números, valores, datas, CPF e saudações viram marcadores no "shape";
 * - G1: teclado numérico (mesmo embaralhado) vira um único elemento "keypad";
 * - G8: itens repetidos de lista viram um modelo com contagem;
 * - G7: o título pesa mais na assinatura.
 */

export interface NormalizeOptions {
  /** Padrões extras de valores dinâmicos (ex.: nomes da massa de teste). */
  dynamicPatterns?: { re: RegExp; token: string }[];
}

const BASE_PATTERNS: { re: RegExp; token: string }[] = [
  { re: /^(olá|ola|oi|bom dia|boa tarde|boa noite)[,!]?\s+.+$/i, token: '$1, <nome>' },
  { re: /[\w.+-]+@[\w-]+\.[\w.-]+/g, token: '<email>' },
  { re: /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, token: '<cpf>' },
  { re: /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, token: '<cnpj>' },
  { re: /R\$\s?-?[\d.]+(,\d{2})?/g, token: 'R$ <valor>' },
  { re: /\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, token: '<data>' },
  { re: /\b\d{1,2}:\d{2}(:\d{2})?\b/g, token: '<hora>' },
  { re: /\(?\d{2}\)?\s?9?\d{4}-?\d{4}/g, token: '<telefone>' },
  { re: /\d+([.,]\d+)*/g, token: '<n>' },
];

export function shapeOf(label: string, opts: NormalizeOptions = {}): string {
  let s = label.replace(/\s+/g, ' ').trim();
  for (const p of [...(opts.dynamicPatterns ?? []), ...BASE_PATTERNS]) s = s.replace(p.re, p.token);
  return s;
}

interface Flat {
  node: RawNode;
  listId?: number;
  depth: number;
}

function flatten(root: RawNode): Flat[] {
  const out: Flat[] = [];
  let listSeq = 0;
  const walk = (n: RawNode, listId: number | undefined, depth: number) => {
    let currentList = listId;
    if (n.role === 'list') currentList = ++listSeq;
    const useful = n.clickable || n.editable || n.heading || n.role === 'progressbar' || n.role === 'alert' || (!!n.label && n.role !== 'root' && n.role !== 'list' && n.role !== 'other');
    if (useful && n.role !== 'root') out.push({ node: n, listId: currentList, depth });
    // Um clicável com rótulo próprio "engole" textos filhos (evita duplicar o rótulo do botão).
    if (n.clickable && n.label) return;
    for (const c of n.children) walk(c, currentList, depth + 1);
  };
  walk(root, undefined, 0);
  return out;
}

function selectorFor(platform: Platform, n: RawNode): { selector: Selector; fallback?: Selector } {
  const label = n.label ?? '';
  if (platform === 'web') {
    return { selector: { type: 'role', value: `${n.role}|${label}` }, fallback: label ? { type: 'text', value: label } : undefined };
  }
  if (platform === 'android') {
    if (n.id && !/^android:id\//.test(n.id)) return { selector: { type: 'id', value: n.id }, fallback: label ? { type: 'accessibility_id', value: label } : undefined };
    if (n.label && n.label !== n.text) return { selector: { type: 'accessibility_id', value: label }, fallback: { type: 'text', value: label } };
    return { selector: { type: 'text', value: label } };
  }
  // iOS
  if (n.id) return { selector: { type: 'accessibility_id', value: n.id }, fallback: label ? { type: 'text', value: label } : undefined };
  return { selector: { type: 'text', value: label } };
}

const DIGIT = /^[0-9]$/;

export function normalize(raw: RawSnapshot, opts: NormalizeOptions = {}): Snapshot {
  const flat = flatten(raw.root);
  let elements: UiElement[] = [];
  const used = new Map<string, number>();

  // G1: teclado numérico
  const keys = flat.filter((f) => f.node.clickable && DIGIT.test(f.node.label ?? ''));
  const digits = new Set(keys.map((k) => k.node.label));
  const isKeypad = digits.size === 10;

  // G8: grupos de lista
  const listGroups = new Map<number, Flat[]>();
  for (const f of flat) {
    if (f.listId !== undefined && (f.node.clickable || f.node.role === 'listitem')) {
      if (!listGroups.has(f.listId)) listGroups.set(f.listId, []);
      listGroups.get(f.listId)!.push(f);
    }
  }
  const collapsedList = new Map<Flat, number>();
  const skip = new Set<Flat>();
  for (const items of listGroups.values()) {
    // Representa a lista pelos itens tocáveis (botão dentro do item), senão pelos próprios itens
    const clickables = items.filter((i) => i.node.clickable);
    const rep = clickables.length >= 2 ? clickables : items.filter((i) => !i.node.clickable);
    if (rep.length < 2) continue;
    collapsedList.set(rep[0], rep.length);
    for (const it of items) if (it !== rep[0]) skip.add(it);
  }
  // Textos de lista não clicáveis repetidos também viram modelo
  const listTexts = flat.filter((f) => f.listId !== undefined && !f.node.clickable && f.node.role !== 'listitem' && listGroups.get(f.listId!)?.length! >= 2);
  for (const t of listTexts) skip.add(t);

  let keypadPushed = false;
  for (const f of flat) {
    if (skip.has(f)) continue;
    const n = f.node;
    if (isKeypad && n.clickable && DIGIT.test(n.label ?? '')) {
      if (!keypadPushed) {
        keypadPushed = true;
        elements.push({
          key: 'keypad:numerico', role: 'keypad', label: 'teclado numérico', shape: 'teclado numérico',
          editable: false, clickable: true, heading: false,
          selector: { type: 'text', value: '0' }, keypad: [...digits].sort() as string[],
        });
      }
      continue;
    }
    const label = (n.label ?? '').trim();
    const count = collapsedList.get(f);
    const shape = count ? 'item de lista' : shapeOf(label, opts);
    const baseKey = `${n.role}:${shape.toLowerCase()}`;
    const seen = used.get(baseKey) ?? 0;
    used.set(baseKey, seen + 1);
    const { selector, fallback } = selectorFor(raw.platform, n);
    elements.push({
      key: seen ? `${baseKey}#${seen + 1}` : baseKey,
      role: n.role, label, shape,
      editable: !!n.editable, clickable: !!n.clickable, heading: !!n.heading,
      selector, fallback, count, bounds: n.bounds,
    });
  }

  // Remove textos estáticos idênticos ao rótulo de um clicável (ruído comum no Flutter)
  const clickLabels = new Set(elements.filter((e) => e.clickable).map((e) => e.label));
  elements = elements.filter((e) => e.clickable || e.editable || e.heading || !clickLabels.has(e.label));

  const title = pickTitle(elements);
  const tokens = tokensOf(elements, title);
  const signature = createHash('sha1').update([...tokens].sort().join('\n')).digest('hex');
  return { platform: raw.platform, app: raw.app, title, elements, tokens, signature, takenAt: raw.takenAt };
}

function pickTitle(elements: UiElement[]): string {
  const h = elements.find((e) => e.heading && e.label);
  if (h) return h.shape;
  const withBounds = elements.filter((e) => e.bounds && !e.clickable && e.label);
  if (withBounds.length) {
    const maxY = Math.max(...elements.map((e) => e.bounds?.[3] ?? 0));
    const top = withBounds.find((e) => e.bounds![1] < maxY * 0.15);
    if (top) return top.shape;
  }
  return '';
}

/** Tokens da assinatura. O título entra 3 vezes (G7). Textos livres longos entram só pela forma curta. */
export function tokensOf(elements: UiElement[], title: string): string[] {
  const tokens: string[] = [];
  if (title) tokens.push(`t:${title.toLowerCase()}`, `t:${title.toLowerCase()}`, `t:${title.toLowerCase()}`);
  for (const e of elements) {
    if (e.role === 'progressbar' || e.role === 'alert') continue;
    const shape = e.shape.toLowerCase().slice(0, 60);
    tokens.push(`${e.role}:${shape}`);
  }
  return tokens;
}

/** Jaccard ponderado sobre multiconjuntos de tokens. */
export function weightedJaccard(a: string[], b: string[]): number {
  const ca = new Map<string, number>();
  const cb = new Map<string, number>();
  for (const t of a) ca.set(t, (ca.get(t) ?? 0) + 1);
  for (const t of b) cb.set(t, (cb.get(t) ?? 0) + 1);
  let min = 0, max = 0;
  for (const k of new Set([...ca.keys(), ...cb.keys()])) {
    const x = ca.get(k) ?? 0, y = cb.get(k) ?? 0;
    min += Math.min(x, y);
    max += Math.max(x, y);
  }
  return max === 0 ? 1 : min / max;
}

/**
 * Funde duas leituras da mesma tela (antes e depois de rolar) — G9.
 * A assinatura e os tokens continuam os da primeira leitura (a que o agente vê ao chegar),
 * só a lista de elementos cresce.
 */
export function mergeSnapshots(a: Snapshot, b: Snapshot): Snapshot {
  const keys = new Set(a.elements.map((e) => e.key));
  const elements = [...a.elements, ...b.elements.filter((e) => !keys.has(e.key))];
  return { ...a, elements };
}
