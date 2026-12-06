import type { Platform } from '../core/types.js';
import type { Screen } from '../map/store.js';
import type { CodeAnalysis, CodeEdge, CodeScreen, FieldRules } from './flutter.js';

/**
 * AGT-1706 e AGT-1708: casa as telas do código com as telas vistas no aparelho e transforma o que o
 * código sabe (títulos, Keys, regras de campo, caminhos) em conhecimento que o agente usa sem IA.
 */

export type CodeState = 'confirmada' | 'so_codigo' | 'so_device';

export interface ReconciledScreen {
  classe: string;
  nome: string;
  arquivo: string;
  rotas: string[];
  estado: Exclude<CodeState, 'so_device'>;
  telaId?: string;
  telaNome?: string;
  score?: number;
}

export interface SuggestedPath { classe: string; nome: string; desde: string; passos: { tela: string; tocar?: string }[] }

export interface Reconciliation {
  plataforma: Platform;
  telas: ReconciledScreen[];
  soDevice: { id: string; nome: string }[];
  cobertura: { telasCodigo: number; confirmadas: number; soCodigo: number; soDevice: number; percentual: number };
  caminhos: SuggestedPath[];
  /** Rótulos que o crawler deve tentar primeiro para chegar às telas que só existem no código. */
  preferirRotulos: string[];
  testesSugeridos: { tela: string; objetivo: string; motivo: string }[];
}

export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/<[^>]*>/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

const codeLabels = (c: CodeScreen) => new Set([c.titulo, c.nome, ...c.textos, ...c.elementos.map((e) => e.rotulo)].filter((x): x is string => !!x).map(norm).filter((x) => x.length > 1));
const deviceLabels = (s: Screen) => new Set([s.title, s.name, ...s.elements.map((e) => e.label)].filter(Boolean).map(norm).filter((x) => x.length > 1));

/** Igualdade com curinga: "ola" casa "ola maria silva" quando o código tinha "Olá, $nome". */
function titleMatch(code: string | undefined, dev: string[]): boolean {
  if (!code) return false;
  const c = norm(code);
  if (!c) return false;
  const wild = /<[^>]*>/.test(code);
  return dev.map(norm).some((d) => d === c || (wild && d.startsWith(c) && c.length >= 3));
}

function score(c: CodeScreen, s: Screen): number {
  const a = codeLabels(c), b = deviceLabels(s);
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const jac = a.size + b.size - inter ? inter / (a.size + b.size - inter) : 0;
  let sc = jac;
  if (titleMatch(c.titulo ?? c.nome, [s.title, s.name])) sc += 0.6;
  const ids = new Set(s.elements.map((e) => e.selector.value));
  const keyHits = c.elementos.filter((e) => (e.chave && ids.has(e.chave)) || (e.identificador && ids.has(e.identificador))).length;
  sc += Math.min(0.6, keyHits * 0.3);
  return sc;
}

/** Exemplos de valor a partir das regras: um que passa e um que o validador recusa. */
export function sampleValues(r: FieldRules): { valido?: string; invalido?: string } {
  if (r.mascara) {
    let d = 1;
    const valido = r.mascara.replace(/[#09]/g, () => String(d++ % 10));
    return { valido, invalido: valido.slice(0, Math.max(1, Math.floor(valido.length / 2))) };
  }
  if (r.maxLength && (r.somenteDigitos || r.teclado === 'number')) return { valido: '1'.repeat(r.maxLength), invalido: '1'.repeat(Math.max(1, r.maxLength - 2)) };
  return {};
}

function suggestTests(c: CodeScreen, estado: ReconciledScreen['estado']) {
  const out: Reconciliation['testesSugeridos'] = [];
  const titulo = c.titulo ?? c.nome;
  if (estado === 'so_codigo') out.push({ tela: c.nome, objetivo: `Abrir a tela ${c.nome} e verificar que aparece "${titulo.replace(/<x>/g, '').trim()}"`, motivo: 'Tela no código que o agente ainda não alcançou' });
  for (const e of c.elementos) {
    if (!e.editavel || !e.regras || !e.rotulo) continue;
    const ex = sampleValues(e.regras);
    for (const msg of e.regras.mensagens) {
      const m = norm(msg);
      let valor: string | undefined;
      if (/informe|obrigat|preencha|digite/.test(m)) valor = '';
      else if (/maior que zero|zero/.test(m)) valor = '0';
      else if (/invalid|digito|incomplet|curto|minimo/.test(m)) valor = ex.invalido ?? 'abc';
      if (valor === undefined) continue;
      const acao = valor === '' ? `deixar ${e.rotulo} em branco` : `preencher ${e.rotulo} com "${valor}"`;
      out.push({ tela: c.nome, objetivo: `Na tela ${c.nome}, ${acao}, continuar e verificar que aparece "${msg}"`, motivo: `Validador em ${e.arquivo}:${e.linha}` });
    }
  }
  return out;
}

function pathTo(target: string, confirmed: Map<string, ReconciledScreen>, edges: CodeEdge[], names: Map<string, string>, platform: Platform): SuggestedPath | undefined {
  // BFS para trás: da tela alvo até a tela confirmada mais próxima
  const prev = new Map<string, CodeEdge>();
  const q = [target];
  const seen = new Set(q);
  const ok = (e: CodeEdge) => !e.plataforma || platform === 'web' || e.plataforma === platform;
  while (q.length) {
    const cur = q.shift()!;
    if (cur !== target && confirmed.has(cur)) {
      const passos: SuggestedPath['passos'] = [];
      let n = cur;
      while (n !== target) { const e = prev.get(n)!; passos.push({ tela: names.get(n) ?? n, tocar: e.gatilho }); n = e.para; }
      passos.push({ tela: names.get(target) ?? target });
      return { classe: target, nome: names.get(target) ?? target, desde: names.get(cur) ?? cur, passos };
    }
    for (const e of edges) if (e.para === cur && ok(e) && !seen.has(e.de)) { seen.add(e.de); prev.set(e.de, e); q.push(e.de); }
  }
  return undefined;
}

export function reconcile(a: CodeAnalysis, screens: Screen[], platform: Platform): Reconciliation {
  // web (Flutter web): vale o que não está preso a uma plataforma móvel só
  const codeScreens = a.telas.filter((t) => (platform === 'web' ? t.plataformas.length > 1 : t.plataformas.includes(platform)));
  const dev = screens.filter((s) => s.platform === platform);
  const pairs: { c: CodeScreen; s: Screen; sc: number }[] = [];
  for (const c of codeScreens) for (const s of dev) { const sc = score(c, s); if (sc >= 0.45) pairs.push({ c, s, sc }); }
  pairs.sort((x, y) => y.sc - x.sc);
  const usedC = new Set<string>(), usedS = new Set<string>();
  const result = new Map<string, ReconciledScreen>();
  for (const p of pairs) {
    if (usedC.has(p.c.classe) || usedS.has(p.s.id)) continue;
    usedC.add(p.c.classe); usedS.add(p.s.id);
    result.set(p.c.classe, { classe: p.c.classe, nome: p.c.nome, arquivo: p.c.arquivo, rotas: p.c.rotas, estado: 'confirmada', telaId: p.s.id, telaNome: p.s.name, score: Math.round(p.sc * 100) / 100 });
  }
  for (const c of codeScreens) if (!result.has(c.classe)) result.set(c.classe, { classe: c.classe, nome: c.nome, arquivo: c.arquivo, rotas: c.rotas, estado: 'so_codigo' });
  const telas = codeScreens.map((c) => result.get(c.classe)!);
  const soDevice = dev.filter((s) => !usedS.has(s.id) && !s.signature.startsWith('csv:')).map((s) => ({ id: s.id, nome: s.name }));
  const confirmed = new Map(telas.filter((t) => t.estado === 'confirmada').map((t) => [t.classe, t]));
  const names = new Map(a.telas.map((t) => [t.classe, t.nome]));
  const caminhos = telas.filter((t) => t.estado === 'so_codigo').map((t) => pathTo(t.classe, confirmed, a.arestas, names, platform)).filter((x): x is SuggestedPath => !!x);
  const preferirRotulos = [...new Set(caminhos.flatMap((c) => c.passos.map((p) => p.tocar).filter((x): x is string => !!x)))];
  const testesSugeridos = codeScreens.flatMap((c) => suggestTests(c, result.get(c.classe)!.estado));
  const confirmadas = confirmed.size;
  return {
    plataforma: platform, telas, soDevice, caminhos, preferirRotulos, testesSugeridos,
    cobertura: { telasCodigo: codeScreens.length, confirmadas, soCodigo: codeScreens.length - confirmadas, soDevice: soDevice.length, percentual: codeScreens.length ? Math.round((confirmadas / codeScreens.length) * 100) : 0 },
  };
}

/**
 * Aprendizado aplicado ao mapa (sem IA): tela confirmada ganha a origem no código, o título como
 * âncora e, nos campos, as regras e um valor de exemplo que passa no validador.
 */
export function learnInto(screen: Screen, c: CodeScreen): boolean {
  let changed = false;
  if (!screen.tags.includes('codigo')) { screen.tags.push('codigo'); changed = true; }
  const origem = { classe: c.classe, arquivo: c.arquivo, rotas: c.rotas };
  if (JSON.stringify(screen.codigo) !== JSON.stringify(origem)) { screen.codigo = origem; changed = true; }
  if (c.titulo && !c.titulo.includes('<x>') && !screen.anchors.includes(c.titulo) && screen.elements.some((e) => norm(e.label) === norm(c.titulo!)) ) { screen.anchors.push(c.titulo); changed = true; }
  for (const el of screen.elements) {
    const ce = c.elementos.find((e) => (e.chave && e.chave === el.selector.value) || (e.identificador && e.identificador === el.selector.value) || (e.rotulo && norm(e.rotulo) === norm(el.label)));
    if (!ce) continue;
    if (ce.regras && el.editable) {
      if (JSON.stringify(el.regras) !== JSON.stringify(ce.regras)) { el.regras = ce.regras; changed = true; }
      const ex = sampleValues(ce.regras);
      if (ex.valido && !el.sample) { el.sample = ex.valido; changed = true; }
    }
    const extra = [ce.chave, ce.identificador].filter((x): x is string => !!x && !el.synonyms.includes(x));
    if (extra.length) { el.synonyms.push(...extra); changed = true; }
  }
  return changed;
}
