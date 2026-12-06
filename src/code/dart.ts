/**
 * Leitura estática de código Dart sem depender do SDK do Dart/Flutter na máquina do agente.
 * Não é um compilador: é um leitor tolerante que entende o suficiente de Flutter para achar
 * telas, rotas, widgets e navegação. Comentários somem (viram espaços, para manter posições e
 * linhas) e strings são catalogadas com a posição, sem interpolação.
 */

export interface DartString { start: number; end: number; value: string; interpolated: boolean }

export interface DartSource {
  path: string;
  /** Texto com comentários trocados por espaços (mesmo tamanho do original). */
  code: string;
  /** Texto com comentários E conteúdo de strings trocados por espaços: busca estrutural sem falso positivo. */
  bare: string;
  strings: DartString[];
  lineStarts: number[];
}

export function parseDart(path: string, text: string): DartSource {
  const n = text.length;
  const code = text.split('');
  const bare = text.split('');
  const strings: DartString[] = [];
  let i = 0;
  const blank = (a: number, b: number, arr: string[]) => { for (let k = a; k < b; k++) if (arr[k] !== '\n') arr[k] = ' '; };
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === '/' && d === '/') { const e = text.indexOf('\n', i); const end = e < 0 ? n : e; blank(i, end, code); blank(i, end, bare); i = end; continue; }
    if (c === '/' && d === '*') {
      // comentários de bloco do Dart podem ser aninhados
      let depth = 1, k = i + 2;
      while (k < n && depth > 0) { if (text[k] === '/' && text[k + 1] === '*') { depth++; k += 2; } else if (text[k] === '*' && text[k + 1] === '/') { depth--; k += 2; } else k++; }
      blank(i, k, code); blank(i, k, bare); i = k; continue;
    }
    if (c === "'" || c === '"' || ((c === 'r' || c === 'R') && (d === "'" || d === '"') && !/[\w$]/.test(text[i - 1] ?? ''))) {
      const raw = c === 'r' || c === 'R';
      const q0 = raw ? i + 1 : i;
      const q = text[q0];
      const triple = text.slice(q0, q0 + 3) === q.repeat(3);
      const delim = triple ? q.repeat(3) : q;
      let k = q0 + delim.length, value = '', interpolated = false;
      while (k < n) {
        if (!raw && text[k] === '\\') { const esc = text[k + 1]; value += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc; k += 2; continue; }
        if (text.startsWith(delim, k)) break;
        if (!triple && text[k] === '\n') break; // string quebrada: para na linha
        if (!raw && text[k] === '$') {
          interpolated = true;
          if (text[k + 1] === '{') { let depth = 1, m = k + 2; while (m < n && depth > 0) { if (text[m] === '{') depth++; else if (text[m] === '}') depth--; m++; } value += '<x>'; k = m; continue; }
          const id = /^[A-Za-z_]\w*/.exec(text.slice(k + 1)); value += '<x>'; k += 1 + (id ? id[0].length : 0); continue;
        }
        value += text[k]; k++;
      }
      const end = Math.min(n, k + delim.length);
      strings.push({ start: i, end, value, interpolated });
      blank(q0 + delim.length, Math.max(q0 + delim.length, k), bare);
      i = end; continue;
    }
    i++;
  }
  const lineStarts = [0];
  for (let k = 0; k < n; k++) if (text[k] === '\n') lineStarts.push(k + 1);
  return { path, code: code.join(''), bare: bare.join(''), strings, lineStarts };
}

export function lineOf(src: DartSource, pos: number): number {
  let lo = 0, hi = src.lineStarts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (src.lineStarts[mid] <= pos) lo = mid; else hi = mid - 1; }
  return lo + 1;
}

/** Posição do fechamento que casa com o abridor em `open` (busca no texto sem strings). */
export function matchClose(src: DartSource, open: number): number {
  const o = src.bare[open], c = o === '(' ? ')' : o === '{' ? '}' : o === '[' ? ']' : '';
  if (!c) return -1;
  let depth = 0;
  for (let k = open; k < src.bare.length; k++) {
    const ch = src.bare[k];
    if (ch === o) depth++;
    else if (ch === c && --depth === 0) return k;
  }
  return -1;
}

export interface Call { name: string; start: number; open: number; close: number }

/** Chamadas `Nome(` (construtor ou função) dentro de [from, to). */
export function findCalls(src: DartSource, names: string[] | RegExp, from = 0, to = src.bare.length): Call[] {
  const re = names instanceof RegExp ? new RegExp(`(?<![\\w$.])(${names.source})\\s*(?:<[^()]*?>)?\\s*\\(`, 'g') : new RegExp(`(?<![\\w$])(?:const\\s+|new\\s+)?(${names.map(esc).join('|')})\\s*(?:<[^()]*?>)?\\s*\\(`, 'g');
  re.lastIndex = from;
  const out: Call[] = [];
  for (let m = re.exec(src.bare); m && m.index < to; m = re.exec(src.bare)) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(src, open);
    if (close < 0 || close > to) continue;
    out.push({ name: m[1], start: m.index + m[0].indexOf(m[1]), open, close });
  }
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Strings literais dentro de um intervalo, em ordem. */
export function stringsIn(src: DartSource, from: number, to: number): DartString[] {
  return src.strings.filter((s) => s.start >= from && s.end <= to);
}

/** Argumento nomeado `nome:` no nível de topo de uma chamada: devolve o intervalo do valor. */
export function namedArg(src: DartSource, call: Call, name: string): { start: number; end: number } | undefined {
  const t = src.bare;
  let depth = 0;
  for (let k = call.open + 1; k < call.close; k++) {
    const ch = t[k];
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth--; continue; }
    if (depth !== 0 || !t.startsWith(name, k) || /[\w$]/.test(t[k - 1] ?? '') || /[\w$]/.test(t[k + name.length] ?? '')) continue;
    const after = /^\s*:/.exec(t.slice(k + name.length, k + name.length + 12));
    if (!after) continue;
    const startVal = k + name.length + after[0].length;
    let e = startVal, dd = 0;
    for (; e < call.close; e++) {
      const c2 = t[e];
      if (c2 === '(' || c2 === '[' || c2 === '{') dd++;
      else if (c2 === ')' || c2 === ']' || c2 === '}') { if (dd === 0) break; dd--; }
      else if (c2 === ',' && dd === 0) break;
    }
    return { start: startVal, end: e };
  }
  return undefined;
}

/** Primeiro argumento posicional de uma chamada. */
export function firstArg(src: DartSource, call: Call): { start: number; end: number } {
  let e = call.open + 1, dd = 0;
  for (; e < call.close; e++) {
    const c2 = src.bare[e];
    if (c2 === '(' || c2 === '[' || c2 === '{') dd++;
    else if (c2 === ')' || c2 === ']' || c2 === '}') dd--;
    else if (c2 === ',' && dd === 0) break;
  }
  return { start: call.open + 1, end: e };
}

export function firstString(src: DartSource, from: number, to: number): DartString | undefined {
  return src.strings.find((s) => s.start >= from && s.end <= to);
}

export interface DartClass { name: string; superclass: string; typeArg?: string; start: number; bodyOpen: number; bodyClose: number; annotations: string[]; mixins: string }

export function classes(src: DartSource): DartClass[] {
  const out: DartClass[] = [];
  const re = /((?:@\w+(?:\([^)]*\))?\s*)*)(?:abstract\s+|final\s+|base\s+|sealed\s+)*class\s+(\w+)(?:<[^{]*?>)?\s+extends\s+([\w.]+)(?:\s*<\s*([\w.]+)[^>]*>)?([^{]*)\{/g;
  for (let m = re.exec(src.bare); m; m = re.exec(src.bare)) {
    const bodyOpen = m.index + m[0].length - 1;
    const bodyClose = matchClose(src, bodyOpen);
    if (bodyClose < 0) continue;
    const annotations = (m[1].match(/@\w+/g) ?? []).map((a) => a.slice(1));
    out.push({ name: m[2], superclass: m[3], typeArg: m[4], start: m.index, bodyOpen, bodyClose, annotations, mixins: m[5] });
  }
  return out;
}
