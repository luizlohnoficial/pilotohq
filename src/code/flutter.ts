import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { Platform } from '../core/types.js';
import { classes, findCalls, firstArg, firstString, lineOf, matchClose, namedArg, parseDart, stringsIn, type Call, type DartClass, type DartSource } from './dart.js';
import { scanSecrets, type SecretHit } from './secrets.js';

/**
 * AGT-1703 a 1707: mapeamento do app Flutter a partir do código.
 * Lê o projeto (lib/, l10n e arquivos de plataforma) e devolve as telas, as rotas, os elementos de
 * cada tela, o grafo de navegação, o que muda entre Android e iOS e as regras dos campos.
 * Roda inteiro dentro da rede: nenhum trecho de código vai para IA.
 */

export type MobilePlatform = Extract<Platform, 'android' | 'ios'>;

export interface FieldRules {
  mascara?: string;
  maxLength?: number;
  teclado?: string;
  somenteDigitos?: boolean;
  oculto?: boolean;
  obrigatorio?: boolean;
  /** Mensagens de erro do validador, na ordem do código. */
  mensagens: string[];
}

export interface CodeElement {
  tipo: 'botao' | 'campo' | 'texto' | 'item';
  widget: string;
  rotulo?: string;
  chave?: string;
  identificador?: string;
  arquivo: string;
  linha: number;
  clicavel: boolean;
  editavel: boolean;
  sensivel?: boolean;
  regras?: FieldRules;
  plataforma?: MobilePlatform;
}

export interface CodeScreen {
  id: string;
  classe: string;
  arquivo: string;
  linha: number;
  nome: string;
  titulo?: string;
  rotas: string[];
  nomesRota: string[];
  parametros: string[];
  elementos: CodeElement[];
  textos: string[];
  plataformas: MobilePlatform[];
  estilo: 'material' | 'cupertino' | 'adaptativo';
  inicial?: boolean;
}

export interface CodeEdge {
  de: string;
  para: string;
  via: string;
  gatilho?: string;
  arquivo: string;
  linha: number;
  plataforma?: MobilePlatform;
}

export interface LintItem { tela: string; widget: string; rotulo?: string; arquivo: string; linha: number; motivo: string }

export interface CodeAnalysis {
  raiz: string;
  analisadoEm: number;
  arquivosDart: number;
  telas: CodeScreen[];
  arestas: CodeEdge[];
  /** Rotas declaradas cujo widget não foi encontrado. */
  rotasSemTela: string[];
  flavors: string[];
  l10n: { arquivo?: string; idioma?: string; chaves: number };
  segredos: SecretHit[];
  lint: LintItem[];
  identificacao: { interativos: number; comIdentificador: number; percentual: number };
  avisos: string[];
}

const WIDGET_BASES = /^(StatelessWidget|StatefulWidget|ConsumerWidget|ConsumerStatefulWidget|HookWidget|HookConsumerWidget|StatefulHookWidget|StatefulHookConsumerWidget|GetView|GetWidget)$/;
const SCAFFOLDS = ['Scaffold', 'CupertinoPageScaffold', 'PlatformScaffold', 'AdaptiveScaffold'];
const BUTTONS = ['ElevatedButton', 'FilledButton', 'OutlinedButton', 'TextButton', 'IconButton', 'FloatingActionButton', 'CupertinoButton', 'MaterialButton', 'ElevatedButton.icon', 'TextButton.icon', 'OutlinedButton.icon', 'FilledButton.icon', 'FloatingActionButton.extended', 'CupertinoButton.filled'];
const TAPPABLES = ['ListTile', 'InkWell', 'GestureDetector', 'CupertinoListTile', 'Card'];
const FIELDS = ['TextField', 'TextFormField', 'CupertinoTextField', 'CupertinoTextFormFieldRow'];
const L10N = /(?:AppLocalizations\.of\(\s*context\s*\)!?|S\.of\(\s*context\s*\)|S\.current|context\.l10n|context\.loc|context\.t|\bl10n|\bloc)\.(\w+)/;
const IGNORE_DIRS = new Set(['.dart_tool', 'build', '.git', '.idea', '.gradle', 'Pods', 'node_modules', '.symlinks', 'ephemeral', 'test', 'integration_test', 'test_driver']);

function walk(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 12) return out;
  for (const name of readdirSync(dir)) {
    if (IGNORE_DIRS.has(name)) continue;
    const p = join(dir, name);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walk(p, out, depth + 1);
    else if (st.size < 2_000_000) out.push(p);
  }
  return out;
}

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toLowerCase();
export function humanize(cls: string): string {
  const base = cls.replace(/(Page|Screen|View|Tela|Pagina|Route|Widget)$/, '') || cls;
  const words = base.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

interface Ctx {
  arb: Record<string, string>;
  consts: Map<string, string>;
  widgetClasses: Map<string, { cls: DartClass; src: DartSource }>;
}

/** Texto de um trecho: string literal, chave de l10n ou constante. */
function textOf(src: DartSource, from: number, to: number, ctx: Ctx): string | undefined {
  const s = firstString(src, from, to);
  const l = L10N.exec(src.bare.slice(from, to));
  if (l && (!s || from + l.index < s.start)) return ctx.arb[l[1]] ?? humanize(l[1]);
  if (s) return s.value.trim() || undefined;
  const id = /^\s*(?:const\s+)?([A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)?)\s*$/.exec(src.bare.slice(from, to));
  if (id && ctx.consts.has(id[1])) return ctx.consts.get(id[1]);
  return undefined;
}

function keyOf(src: DartSource, call: Call): string | undefined {
  const k = namedArg(src, call, 'key');
  if (!k) return undefined;
  const t = src.bare.slice(k.start, k.end);
  if (!/(Key|ValueKey|ObjectKey)\s*(<[^>]*>)?\s*\(/.test(t)) return undefined;
  return firstString(src, k.start, k.end)?.value;
}

/** Plataforma de um ponto do código, se ele estiver dentro de um `if (Platform.isIOS)` e parecidos. */
function platformGate(src: DartSource, pos: number, limitStart: number): MobilePlatform | undefined {
  const t = src.bare;
  const from = Math.max(limitStart, pos - 600);
  const re = /\bif\s*\(/g; re.lastIndex = from;
  let found: MobilePlatform | undefined;
  for (let m = re.exec(t); m && m.index < pos; m = re.exec(t)) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(src, open);
    if (close < 0 || close > pos) continue;
    const cond = t.slice(open, close + 1).replace(/\s+/g, '');
    let p: MobilePlatform | undefined;
    if (/Platform\.isIOS|==TargetPlatform\.iOS|isCupertino/.test(cond)) p = /!Platform\.isIOS|!=TargetPlatform\.iOS/.test(cond) ? 'android' : 'ios';
    else if (/Platform\.isAndroid|==TargetPlatform\.android/.test(cond)) p = /!Platform\.isAndroid|!=TargetPlatform\.android/.test(cond) ? 'ios' : 'android';
    if (!p) continue;
    // ainda dentro do bloco do if? (bloco com chaves ou comando único sem ';' no meio)
    const rest = t.slice(close + 1, pos);
    const trimmed = rest.trimStart();
    let inside = false;
    if (trimmed.startsWith('{')) { const b = matchClose(src, close + 1 + rest.indexOf('{')); inside = b < 0 || b > pos; }
    else {
      // comando único ou "if" de coleção: vale até o primeiro ';' ou ',' no mesmo nível
      let depth = 0; inside = true;
      for (const ch of rest) {
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') { if (--depth < 0) { inside = false; break; } }
        else if ((ch === ';' || ch === ',') && depth === 0) { inside = false; break; }
      }
    }
    if (inside) found = p;
  }
  return found;
}

function collectConsts(src: DartSource, consts: Map<string, string>) {
  // classes de qualquer tipo (com ou sem extends), para nomear Rotas.cpf
  const owners: { name: string; open: number; close: number }[] = [];
  const cre = /\bclass\s+(\w+)[^{;]*\{/g;
  for (let m = cre.exec(src.bare); m; m = cre.exec(src.bare)) { const open = m.index + m[0].length - 1; owners.push({ name: m[1], open, close: matchClose(src, open) }); }
  const re = /(?:static\s+)?const\s+(?:String\s+)?(\w+)\s*=\s*$/;
  for (const s of src.strings) {
    const m = re.exec(src.bare.slice(Math.max(0, s.start - 80), s.start));
    if (!m || s.interpolated) continue;
    const owner = owners.filter((c) => c.open < s.start && c.close > s.end).sort((a, b) => b.open - a.open)[0];
    if (owner) consts.set(`${owner.name}.${m[1]}`, s.value); else consts.set(m[1], s.value);
  }
}

function loadArb(root: string, files: string[], avisos: string[]): { map: Record<string, string>; arquivo?: string; idioma?: string } {
  const arbs = files.filter((f) => f.endsWith('.arb'));
  if (!arbs.length) return { map: {} };
  const rank = (f: string) => (/_pt_BR\.arb$/i.test(f) ? 0 : /_pt\.arb$/i.test(f) ? 1 : /_en\.arb$/i.test(f) ? 3 : 2);
  const best = arbs.sort((a, b) => rank(a) - rank(b))[0];
  try {
    const raw = JSON.parse(readFileSync(best, 'utf8')) as Record<string, unknown>;
    const map: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) if (!k.startsWith('@') && typeof v === 'string') map[k] = v.replace(/\{[^}]*\}/g, '<x>');
    return { map, arquivo: relative(root, best), idioma: typeof raw['@@locale'] === 'string' ? raw['@@locale'] as string : /_(\w+)\.arb$/.exec(best)?.[1] };
  } catch { avisos.push(`Não consegui ler ${relative(root, best)}`); return { map: {} }; }
}

export function analyzeFlutter(root: string): CodeAnalysis {
  const avisos: string[] = [];
  const all = walk(root);
  const dartFiles = all.filter((f) => f.endsWith('.dart') && !/\.(g|freezed|gr|mocks)\.dart$/.test(f));
  if (!dartFiles.length) avisos.push('Nenhum arquivo .dart encontrado: confira a pasta do app no repositório.');
  const rel = (f: string) => relative(root, f).split(sep).join('/');
  const segredos = scanSecrets(root, all);
  const secretValues = new Set(segredos.map((s) => s.valor));
  const arb = loadArb(root, all, avisos);
  const sources = dartFiles.map((f) => parseDart(rel(f), readFileSync(f, 'utf8')));
  // nada que parece segredo vira texto de tela
  for (const src of sources) src.strings = src.strings.filter((s) => !secretValues.has(s.value));

  const ctx: Ctx = { arb: arb.map, consts: new Map(), widgetClasses: new Map() };
  for (const src of sources) collectConsts(src, ctx.consts);
  const allClasses: { cls: DartClass; src: DartSource }[] = [];
  for (const src of sources) for (const cls of classes(src)) allClasses.push({ cls, src });
  for (const c of allClasses) if (WIDGET_BASES.test(c.cls.superclass)) ctx.widgetClasses.set(c.cls.name, c);
  // State<X> → X
  const stateOf = new Map<string, { cls: DartClass; src: DartSource }>();
  for (const c of allClasses) if (/^(State|ConsumerState|HookState)$/.test(c.cls.superclass) && c.cls.typeArg) stateOf.set(c.cls.typeArg, c);
  const spans = (name: string) => {
    const w = ctx.widgetClasses.get(name);
    if (!w) return [];
    const out = [{ src: w.src, from: w.cls.bodyOpen, to: w.cls.bodyClose }];
    const st = stateOf.get(name);
    if (st) out.push({ src: st.src, from: st.cls.bodyOpen, to: st.cls.bodyClose });
    return out;
  };

  // ---- rotas ----
  const routeToClass = new Map<string, string>();
  const nameToRoute = new Map<string, string>();
  const rotasSemTela: string[] = [];
  let inicial: string | undefined;
  const targetClass = (src: DartSource, from: number, to: number): string | undefined => {
    const re = /(?<![\w$.])(?:const\s+|new\s+)?([A-Z]\w*)\s*(?:<[^()]*?>)?\s*\(/g; re.lastIndex = from;
    for (let m = re.exec(src.bare); m && m.index < to; m = re.exec(src.bare)) if (ctx.widgetClasses.has(m[1])) return m[1];
    return undefined;
  };
  const strOrConst = (src: DartSource, r?: { start: number; end: number }) => (r ? textOf(src, r.start, r.end, { ...ctx, arb: {} }) : undefined);
  for (const src of sources) {
    // MaterialApp(routes: {...}, initialRoute:, home:)
    for (const app of findCalls(src, ['MaterialApp', 'CupertinoApp', 'GetMaterialApp', 'MaterialApp.router', 'CupertinoApp.router'])) {
      const r = namedArg(src, app, 'routes');
      if (r) {
        const body = src.bare.slice(r.start, r.end);
        const entry = /([^,{]+?)\s*:\s*\([^)]*\)\s*=>/g;
        for (let m = entry.exec(body); m; m = entry.exec(body)) {
          const keyStart = r.start + m.index, keyEnd = keyStart + m[1].length;
          const path = strOrConst(src, { start: keyStart, end: keyEnd });
          const after = r.start + m.index + m[0].length;
          const cls = targetClass(src, after, Math.min(r.end, after + 200));
          if (path && cls) routeToClass.set(path, cls); else if (path) rotasSemTela.push(path);
        }
      }
      const ir = strOrConst(src, namedArg(src, app, 'initialRoute'));
      if (ir) inicial = ir;
      const home = namedArg(src, app, 'home');
      if (home) { const cls = targetClass(src, home.start, home.end); if (cls) { routeToClass.set('/', cls); inicial ??= '/'; } }
    }
    // GoRouter(initialLocation:) e GoRoute(path:, name:, builder:)
    for (const gr of findCalls(src, ['GoRouter'])) { const il = strOrConst(src, namedArg(src, gr, 'initialLocation')); if (il) inicial = il; }
    const goRoutes = findCalls(src, ['GoRoute']);
    const fullPath = (g: Call): string => {
      const own = strOrConst(src, namedArg(src, g, 'path')) ?? '';
      if (own.startsWith('/')) return own;
      const parent = goRoutes.filter((p) => p !== g && p.open < g.start && p.close > g.close).sort((a, b) => b.open - a.open)[0];
      const base = parent ? fullPath(parent) : '';
      return `${base.replace(/\/$/, '')}/${own}`;
    };
    for (const g of goRoutes) {
      const path = fullPath(g);
      const name = strOrConst(src, namedArg(src, g, 'name'));
      const b = namedArg(src, g, 'builder') ?? namedArg(src, g, 'pageBuilder');
      const cls = b ? targetClass(src, b.start, b.end) : undefined;
      if (cls) routeToClass.set(path, cls); else rotasSemTela.push(path);
      if (name) nameToRoute.set(name, path);
    }
    // onGenerateRoute: case '/x': ... X()
    const caseRe = /case\s+/g;
    for (let m = caseRe.exec(src.bare); m; m = caseRe.exec(src.bare)) {
      const colon = src.bare.indexOf(':', m.index);
      const label = strOrConst(src, { start: m.index + m[0].length, end: colon });
      if (!label || !label.startsWith('/')) continue;
      const next = src.bare.slice(colon).search(/\bcase\b|\bdefault\b/);
      const end = next < 0 ? src.bare.length : colon + next;
      const cls = targetClass(src, colon, end);
      if (cls) routeToClass.set(label, cls);
    }
    // auto_route: AutoRoute(page: XRoute.page, path: '/x')
    for (const a of findCalls(src, ['AutoRoute', 'CustomRoute', 'AdaptiveRoute', 'MaterialRoute', 'CupertinoRoute'])) {
      const page = namedArg(src, a, 'page');
      const m = page ? /(\w+)Route\.page/.exec(src.bare.slice(page.start, page.end)) : null;
      if (!m) continue;
      const cls = [m[1], `${m[1]}Page`, `${m[1]}Screen`, `${m[1]}View`].find((c) => ctx.widgetClasses.has(c));
      const path = strOrConst(src, namedArg(src, a, 'path')) ?? `/${snake(m[1])}`;
      if (cls) routeToClass.set(path, cls); else rotasSemTela.push(path);
      if (/initial\s*:\s*true/.test(src.bare.slice(a.open, a.close))) inicial ??= path;
    }
  }
  const autoRouteClass = (r: string) => [r, `${r}Page`, `${r}Screen`, `${r}View`].find((c) => ctx.widgetClasses.has(c));

  // ---- telas ----
  const routed = new Set(routeToClass.values());
  const pageNames = [...ctx.widgetClasses.keys()].filter((name) => {
    const w = ctx.widgetClasses.get(name)!;
    if (w.cls.annotations.includes('RoutePage') || routed.has(name)) return true;
    return spans(name).some((s) => findCalls(s.src, SCAFFOLDS, s.from, s.to).length > 0);
  });
  const pageSet = new Set(pageNames);
  // widgets do projeto que funcionam como botão (ex.: PrimaryButton(label: 'Entrar', onPressed: ...))
  const customButtons = [...ctx.widgetClasses.keys()].filter((n) => !pageSet.has(n) && spans(n).some((s) => /\bonPressed\b|\bonTap\b|VoidCallback/.test(s.src.bare.slice(s.from, s.to))));

  const telas: CodeScreen[] = [];
  const arestas: CodeEdge[] = [];
  const lint: LintItem[] = [];
  const routesOf = (cls: string) => [...routeToClass.entries()].filter(([, c]) => c === cls).map(([p]) => p);

  for (const name of pageNames) {
    const w = ctx.widgetClasses.get(name)!;
    const sp = spans(name);
    const elementos: CodeElement[] = [];
    const textos: string[] = [];
    let titulo: string | undefined;
    let cupertino = 0, material = 0;
    for (const { src, from, to } of sp) {
      if (findCalls(src, ['CupertinoPageScaffold', 'CupertinoNavigationBar', 'CupertinoButton', 'CupertinoTextField'], from, to).length) cupertino++;
      if (findCalls(src, ['Scaffold', 'AppBar', 'ElevatedButton', 'TextField', 'TextFormField'], from, to).length) material++;
      const semantics = findCalls(src, ['Semantics'], from, to).map((c) => ({ c, label: textOf(src, ...rng(namedArg(src, c, 'label')), ctx), id: textOf(src, ...rng(namedArg(src, c, 'identifier')), ctx) }));
      const semFor = (call: Call) => semantics.filter((s) => s.c.open < call.start && s.c.close > call.close).sort((a, b) => b.c.open - a.c.open)[0];
      // título
      for (const bar of findCalls(src, ['AppBar', 'SliverAppBar', 'CupertinoNavigationBar', 'CupertinoSliverNavigationBar'], from, to)) {
        const t = namedArg(src, bar, 'title') ?? namedArg(src, bar, 'middle') ?? namedArg(src, bar, 'largeTitle');
        if (t && !titulo) titulo = textOf(src, t.start, t.end, ctx);
      }
      // textos
      for (const t of findCalls(src, ['Text', 'Text.rich', 'SelectableText'], from, to)) {
        const a = firstArg(src, t);
        const v = textOf(src, a.start, a.end, ctx);
        if (v) textos.push(v);
      }
      const add = (call: Call, e: Omit<CodeElement, 'arquivo' | 'linha' | 'chave' | 'identificador' | 'plataforma'>) => {
        const sem = semFor(call);
        const el: CodeElement = { ...e, chave: keyOf(src, call), identificador: sem?.id, arquivo: src.path, linha: lineOf(src, call.start), plataforma: platformGate(src, call.start, from) };
        if (!el.rotulo && sem?.label) el.rotulo = sem.label;
        elementos.push(el);
        return el;
      };
      // botões
      const btnCalls = [...findCalls(src, BUTTONS, from, to), ...findCalls(src, TAPPABLES, from, to).filter((c) => /\bon(Tap|Pressed|LongPress)\s*:/.test(src.bare.slice(c.open, c.close))), ...findCalls(src, customButtons, from, to)];
      for (const b of btnCalls) {
        const lbl = (['label', 'text', 'title', 'titulo', 'rotulo', 'tooltip'].map((n) => namedArg(src, b, n)).find(Boolean));
        let rotulo = lbl ? textOf(src, lbl.start, lbl.end, ctx) : undefined;
        if (!rotulo) { const inner = findCalls(src, ['Text'], b.open, b.close)[0]; if (inner) { const a = firstArg(src, inner); rotulo = textOf(src, a.start, a.end, ctx); } }
        add(b, { tipo: TAPPABLES.includes(b.name) ? 'item' : 'botao', widget: b.name, rotulo, clicavel: true, editavel: false });
      }
      // campos
      for (const f of findCalls(src, FIELDS, from, to)) {
        const dec = namedArg(src, f, 'decoration');
        let rotulo: string | undefined;
        if (dec) for (const n of ['labelText', 'hintText', 'helperText']) { const d = findCalls(src, ['InputDecoration'], dec.start, dec.end)[0]; const r = d ? namedArg(src, d, n) : undefined; if (r && !rotulo) rotulo = textOf(src, r.start, r.end, ctx); }
        if (!rotulo) { const p = namedArg(src, f, 'placeholder') ?? namedArg(src, f, 'prefix'); if (p) rotulo = textOf(src, p.start, p.end, ctx); }
        const args = src.bare.slice(f.open, f.close);
        const regras: FieldRules = { mensagens: [] };
        const v = namedArg(src, f, 'validator');
        if (v) {
          // mensagens devolvidas pelo validador (inline ou método da classe)
          let vs = v.start, ve = v.end;
          const ref = /^\s*(_?\w+)\s*$/.exec(src.bare.slice(v.start, v.end));
          if (ref) { const m = new RegExp(`\\b${ref[1]}\\s*\\([^)]*\\)\\s*(?:=>|\\{)`).exec(src.bare.slice(from, to)); if (m) { vs = from + m.index; const ob = src.bare.indexOf('{', vs); const cl = src.bare[vs + m[0].length - 1] === '{' ? matchClose(src, vs + m[0].length - 1) : src.bare.indexOf(';', vs); ve = cl > 0 ? cl : vs + 300; void ob; } }
          for (const s of stringsIn(src, vs, ve)) if (/\breturn\s*$/.test(src.bare.slice(Math.max(0, s.start - 12), s.start)) || /=>\s*$/.test(src.bare.slice(Math.max(0, s.start - 6), s.start))) regras.mensagens.push(s.value);
          const l10nMsgs = src.bare.slice(vs, ve).matchAll(new RegExp(L10N.source, 'g'));
          for (const m of l10nMsgs) { const t = ctx.arb[m[1]]; if (t && /return\s+[^;]*$/.test(src.bare.slice(Math.max(vs, vs + (m.index ?? 0) - 60), vs + (m.index ?? 0) + 1))) regras.mensagens.push(t); }
          regras.obrigatorio = /isEmpty|== null|trim\(\)\.isEmpty|isNullOrEmpty/.test(src.bare.slice(vs, ve));
        }
        const MASKS = ['MaskTextInputFormatter', 'MaskedInputFormatter', 'TextInputMask'];
        let fm = findCalls(src, MASKS, f.open, f.close)[0];
        if (!fm) {
          // formatter guardado num campo da classe: inputFormatters: [_mascara]
          const fmt = namedArg(src, f, 'inputFormatters');
          for (const id of fmt ? src.bare.slice(fmt.start, fmt.end).match(/\b_?\w+\b/g) ?? [] : []) {
            const decl = new RegExp(`\\b${id}\\s*=\\s*(?:const\\s+)?(?:${MASKS.join('|')})\\s*\\(`).exec(src.bare.slice(from, to));
            if (decl) { fm = findCalls(src, MASKS, from + decl.index, to)[0]; break; }
          }
        }
        if (fm) { const mk = namedArg(src, fm, 'mask'); const s = mk ? firstString(src, mk.start, mk.end) : firstString(src, fm.open, fm.close); if (s) regras.mascara = s.value; }
        const ml = /maxLength\s*:\s*(\d+)|LengthLimitingTextInputFormatter\s*\(\s*(\d+)/.exec(args);
        if (ml) regras.maxLength = Number(ml[1] ?? ml[2]);
        const kb = /keyboardType\s*:\s*(?:const\s+)?TextInputType\.(\w+)/.exec(args);
        if (kb) regras.teclado = kb[1];
        if (/FilteringTextInputFormatter\.digitsOnly/.test(args)) regras.somenteDigitos = true;
        if (/obscureText\s*:\s*true/.test(args)) regras.oculto = true;
        const el = add(f, { tipo: 'campo', widget: f.name, rotulo, clicavel: false, editavel: true, sensivel: !!regras.oculto || /senha|cpf|cart[aã]o|token|c[oó]digo/i.test(rotulo ?? ''), regras });
        void el;
      }
    }
    // navegação a partir desta tela
    for (const { src, from, to } of sp) {
      const t = src.bare;
      const methods: { name: string; from: number; to: number }[] = [];
      const mre = /(?:void|Future<void>|Future|FutureOr<void>)\s+(_?\w+)\s*\([^)]*\)\s*(?:async\s*)?\{/g; mre.lastIndex = from;
      for (let m = mre.exec(t); m && m.index < to; m = mre.exec(t)) { const ob = m.index + m[0].length - 1; methods.push({ name: m[1], from: ob, to: matchClose(src, ob) }); }
      const tappables = elementos.filter((e) => e.arquivo === src.path && e.clicavel);
      const btnSpans = [...findCalls(src, BUTTONS, from, to), ...findCalls(src, TAPPABLES, from, to), ...findCalls(src, customButtons, from, to)];
      const triggerAt = (pos: number): string | undefined => {
        const inner = btnSpans.filter((b) => b.open < pos && b.close > pos).sort((a, b) => b.open - a.open)[0];
        if (inner) return tappables.find((e) => e.linha === lineOf(src, inner.start) && e.widget === inner.name)?.rotulo;
        const meth = methods.find((m) => m.from < pos && m.to > pos);
        if (meth) {
          const caller = btnSpans.find((b) => new RegExp(`\\b${meth.name}\\b`).test(t.slice(b.open, b.close)));
          if (caller) return tappables.find((e) => e.linha === lineOf(src, caller.start) && e.widget === caller.name)?.rotulo;
        }
        return undefined;
      };
      const push = (para: string | undefined, via: string, pos: number) => {
        if (!para || para === name) return;
        arestas.push({ de: name, para, via, gatilho: triggerAt(pos), arquivo: src.path, linha: lineOf(src, pos), plataforma: platformGate(src, pos, from) });
      };
      const pathTarget = (p?: string) => {
        if (!p) return undefined;
        const clean = p.split('?')[0];
        if (routeToClass.has(clean)) return routeToClass.get(clean);
        // '/conta/<x>' casa com '/conta/:id'
        for (const [route, cls] of routeToClass) { const re = new RegExp(`^${route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:\w+/g, '[^/]+')}$`); if (re.test(clean.replace(/<x>/g, 'x'))) return cls; }
        return undefined;
      };
      const callRe = /\b(Navigator(?:\.of\(\s*context\s*\))?|context|GoRouter\.of\(\s*context\s*\)|context\.router|AutoRouter\.of\(\s*context\s*\)|Get)\s*\.\s*(pushNamed|pushReplacementNamed|pushNamedAndRemoveUntil|popAndPushNamed|go|push|pushReplacement|replace|goNamed|pushAndRemoveUntil|navigate|toNamed|offNamed|offAllNamed|to|off)\s*(?:<[^()]*?>)?\s*\(/g;
      callRe.lastIndex = from;
      for (let m = callRe.exec(t); m && m.index < to; m = callRe.exec(t)) {
        const open = m.index + m[0].length - 1, close = matchClose(src, open);
        if (close < 0) continue;
        const obj = m[1].replace(/\s/g, ''), verb = m[2];
        const call: Call = { name: verb, start: m.index, open, close };
        const args = firstArg(src, call);
        const literal = () => textOf(src, args.start, args.end, { ...ctx, arb: {} });
        if (/^(Navigator|Get)/.test(obj) && /Named$/.test(verb)) { push(pathTarget(literal() ?? firstString(src, open, close)?.value), `${obj.split('.')[0]}.${verb}`, m.index); continue; }
        if (/^(context\.router|AutoRouter)/.test(obj)) { const r = /(?:const\s+)?(\w+)Route\b/.exec(t.slice(open, close)); push(r ? autoRouteClass(r[1]) : undefined, `auto_route.${verb}`, m.index); continue; }
        if (/^(Navigator|Get)/.test(obj)) { push(targetClass(src, open, close), `${obj.split('.')[0]}.${verb}`, m.index); continue; }
        if (verb === 'goNamed' || verb === 'pushNamed') { const nm = literal(); push(pathTarget(nm ? nameToRoute.get(nm) : undefined), `go_router.${verb}`, m.index); continue; }
        if (['go', 'push', 'pushReplacement', 'replace'].includes(verb)) push(pathTarget(literal()), `go_router.${verb}`, m.index);
      }
    }
    const parametros = new Set<string>();
    for (const r of routesOf(name)) for (const p of r.match(/:(\w+)/g) ?? []) parametros.add(p.slice(1));
    for (const m of w.src.bare.slice(w.cls.bodyOpen, w.cls.bodyClose).matchAll(/required\s+this\.(\w+)/g)) parametros.add(m[1]);
    if (!titulo) titulo = textos.find((t) => !t.includes('<x>') && t.length > 2 && t.length < 60);
    const nome = titulo ?? humanize(name);
    for (const e of elementos) if ((e.clicavel || e.editavel) && !e.chave && !e.identificador)
      lint.push({ tela: nome, widget: e.widget, rotulo: e.rotulo, arquivo: e.arquivo, linha: e.linha, motivo: e.editavel ? 'Campo sem Key nem Semantics(identifier)' : 'Elemento tocável sem Key nem Semantics(identifier)' });
    telas.push({
      id: snake(name), classe: name, arquivo: w.src.path, linha: lineOf(w.src, w.cls.start), nome, titulo,
      rotas: routesOf(name), nomesRota: [...nameToRoute.entries()].filter(([, p]) => routeToClass.get(p) === name).map(([n]) => n),
      parametros: [...parametros], elementos, textos: [...new Set(textos)],
      plataformas: ['android', 'ios'], estilo: cupertino && material ? 'adaptativo' : cupertino ? 'cupertino' : 'material',
    });
  }

  // tela inicial e plataformas (uma tela que só se alcança por caminho de iOS é só de iOS)
  const byClass = new Map(telas.map((t) => [t.classe, t]));
  const ini = inicial ? routeToClass.get(inicial) ?? routeToClass.get(inicial.split('?')[0]) : undefined;
  if (ini && byClass.has(ini)) byClass.get(ini)!.inicial = true;
  for (const tela of telas) {
    if (tela.inicial) continue;
    const entra = arestas.filter((a) => a.para === tela.classe);
    if (entra.length && entra.every((a) => a.plataforma)) {
      const ps = [...new Set(entra.map((a) => a.plataforma!))];
      if (ps.length === 1) tela.plataformas = ps;
    }
  }

  // flavors: lib/main_<flavor>.dart e productFlavors do Gradle
  const flavors = new Set<string>();
  for (const f of dartFiles) { const m = /main_(\w+)\.dart$/.exec(f); if (m) flavors.add(m[1]); }
  const gradle = all.find((f) => /android[\\/]app[\\/]build\.gradle(\.kts)?$/.test(f));
  if (gradle) {
    const g = readFileSync(gradle, 'utf8');
    const pf = /productFlavors\s*\{([\s\S]*?)\n\s*\}\s*\n/.exec(g);
    if (pf) for (const m of pf[1].matchAll(/^\s*(?:create\(\s*"(\w+)"\s*\)|(\w+))\s*\{/gm)) flavors.add(m[1] ?? m[2]);
  }

  const interativos = telas.flatMap((t) => t.elementos).filter((e) => e.clicavel || e.editavel);
  const com = interativos.filter((e) => e.chave || e.identificador).length;
  return {
    raiz: root, analisadoEm: Date.now(), arquivosDart: dartFiles.length, telas, arestas,
    rotasSemTela: [...new Set(rotasSemTela)], flavors: [...flavors].sort(),
    l10n: { arquivo: arb.arquivo, idioma: arb.idioma, chaves: Object.keys(arb.map).length },
    segredos, lint,
    identificacao: { interativos: interativos.length, comIdentificador: com, percentual: interativos.length ? Math.round((com / interativos.length) * 100) : 100 },
    avisos,
  };
}

function rng(r?: { start: number; end: number }): [number, number] { return r ? [r.start, r.end] : [0, 0]; }
