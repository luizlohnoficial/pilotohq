import type { RawNode } from '../core/types.js';

// Converte a árvore de cada plataforma para RawNode.
// Android: page source do UiAutomator2 (Flutter expõe Semantics em content-desc).
// iOS: page source do XCUITest. Web: ariaSnapshot do Playwright.

interface XmlEl {
  tag: string;
  attrs: Record<string, string>;
  children: XmlEl[];
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };

function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (m) => ENTITIES[m]);
}

/** Parser XML mínimo para page source (sem DTD, sem CDATA relevante). */
export function parseXml(xml: string): XmlEl {
  const root: XmlEl = { tag: '#root', attrs: {}, children: [] };
  const stack: XmlEl[] = [root];
  const tagRe = /<(\/?)([\w.:-]+)((?:\s+[\w.:-]+\s*=\s*"[^"]*")*)\s*(\/?)>|<\?[^>]*\?>|<!--[\s\S]*?-->/g;
  const attrRe = /([\w.:-]+)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml))) {
    if (!m[2]) continue; // declaração ou comentário
    const [, closing, tag, attrText, selfClose] = m;
    if (closing) {
      while (stack.length > 1 && stack.pop()!.tag !== tag) { /* fecha até achar */ }
      continue;
    }
    const attrs: Record<string, string> = {};
    let a: RegExpExecArray | null;
    attrRe.lastIndex = 0;
    while ((a = attrRe.exec(attrText ?? ''))) attrs[a[1]] = decode(a[2]);
    const el: XmlEl = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(el);
    if (!selfClose) stack.push(el);
  }
  return root;
}

function parseAndroidBounds(b?: string): [number, number, number, number] | undefined {
  const m = b?.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : undefined;
}

function androidRole(cls: string, a: Record<string, string>): string {
  if (/EditText/.test(cls)) return 'textbox';
  if (/CheckBox/.test(cls)) return 'checkbox';
  if (/Switch|ToggleButton/.test(cls)) return 'switch';
  if (/RadioButton/.test(cls)) return 'radio';
  if (/ProgressBar/.test(cls)) return 'progressbar';
  if (/RecyclerView|ListView|ScrollView|GridView/.test(cls)) return 'list';
  if (/Button/.test(cls)) return 'button';
  if (/Image/.test(cls) && a.clickable !== 'true') return 'img';
  if (a.clickable === 'true') return 'button';
  return 'text';
}

export function parseAndroid(xml: string): RawNode {
  const conv = (el: XmlEl): RawNode => {
    const a = el.attrs;
    const cls = a.class ?? el.tag;
    const label = (a['content-desc'] || a.text || '').trim();
    return {
      role: el.tag === '#root' || el.tag === 'hierarchy' ? 'root' : androidRole(cls, a),
      label: label || undefined,
      text: a.text || undefined,
      id: a['resource-id'] || undefined,
      editable: /EditText/.test(cls),
      clickable: a.clickable === 'true' || a['long-clickable'] === 'true',
      heading: a.heading === 'true',
      scrollable: a.scrollable === 'true',
      bounds: parseAndroidBounds(a.bounds),
      pkg: a.package,
      children: el.children.map(conv),
    };
  };
  return conv(parseXml(xml));
}

const IOS_ROLES: Record<string, string> = {
  XCUIElementTypeButton: 'button',
  XCUIElementTypeLink: 'link',
  XCUIElementTypeTextField: 'textbox',
  XCUIElementTypeSecureTextField: 'textbox',
  XCUIElementTypeSearchField: 'textbox',
  XCUIElementTypeTextView: 'textbox',
  XCUIElementTypeStaticText: 'text',
  XCUIElementTypeNavigationBar: 'heading',
  XCUIElementTypeSwitch: 'switch',
  XCUIElementTypeCell: 'listitem',
  XCUIElementTypeTable: 'list',
  XCUIElementTypeCollectionView: 'list',
  XCUIElementTypeScrollView: 'list',
  XCUIElementTypeImage: 'img',
  XCUIElementTypeActivityIndicator: 'progressbar',
  XCUIElementTypeAlert: 'alert',
  XCUIElementTypeKey: 'button',
};

export function parseIos(xml: string): RawNode {
  const conv = (el: XmlEl): RawNode | null => {
    const a = el.attrs;
    if (a.visible === 'false') return null;
    const role = IOS_ROLES[el.tag] ?? (a.traits?.includes('Button') ? 'button' : 'other');
    const label = (a.label || a.name || a.value || '').trim();
    const x = Number(a.x), y = Number(a.y), w = Number(a.width), h = Number(a.height);
    return {
      role: el.tag === '#root' || el.tag === 'AppiumAUT' ? 'root' : role,
      label: label || undefined,
      text: a.value || undefined,
      id: a.name || undefined,
      editable: role === 'textbox',
      clickable: ['button', 'link', 'switch', 'listitem'].includes(role) || a.traits?.includes('Button') === true,
      heading: role === 'heading' || a.traits?.includes('Header') === true,
      bounds: Number.isFinite(x) ? [x, y, x + w, y + h] : undefined,
      pkg: el.tag === 'XCUIElementTypeApplication' ? a.name : undefined,
      children: el.children.map(conv).filter((n): n is RawNode => n !== null),
    };
  };
  return conv(parseXml(xml)) ?? { role: 'root', children: [] };
}

const WEB_CLICKABLE = new Set(['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'switch', 'option', 'combobox']);
const WEB_EDITABLE = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox']);

/**
 * Lê o texto do `locator.ariaSnapshot()` do Playwright:
 *   - heading "Pix" [level=1]
 *   - button "Entrar"
 *   - text: Saldo R$ 10,00
 *   - list:
 *     - listitem: Cartão final 1234
 */
/** Papéis cujo texto inline é o conteúdo: mensagens de erro ("alert: Senha incorreta") e de status contam. */
const INLINE_LABEL = new Set(['text', 'paragraph', 'listitem', 'cell', 'alert', 'status', 'note']);

export function parseAriaSnapshot(yaml: string): RawNode {
  const root: RawNode = { role: 'root', children: [] };
  const stack: { indent: number; node: RawNode }[] = [{ indent: -1, node: root }];
  const lineRe = /^(\s*)- (?:([\w-]+)(?: (?:"((?:[^"\\]|\\.)*)"|\/((?:[^/\\]|\\.)*)\/))?((?: \[[^\]]*\])*)|("?)(\/[\w-]+))(?::(?: (.*))?)?$/;
  for (const line of yaml.split('\n')) {
    if (!line.trim()) continue;
    const m = line.match(lineRe);
    if (!m) continue;
    const indent = m[1].length;
    if (m[7]) continue; // propriedade como /url
    const role = m[2];
    const name = (m[3] ?? m[4] ?? '').replace(/\\(.)/g, '$1');
    const attrs = m[5] ?? '';
    const inline = (m[8] ?? '').replace(/^"(.*)"$/, '$1');
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    // Texto inline vira rótulo só em papéis de conteúdo; num campo ("textbox: 123...") é o valor digitado, que não entra.
    const label = (name || (INLINE_LABEL.has(role) ? inline : '')).trim();
    const node: RawNode = {
      role: role === 'paragraph' ? 'text' : role,
      label: label || undefined,
      text: inline || undefined,
      editable: WEB_EDITABLE.has(role),
      clickable: WEB_CLICKABLE.has(role),
      heading: role === 'heading',
      children: [],
    };
    if (/\[disabled\]/.test(attrs)) node.clickable = false;
    stack[stack.length - 1].node.children.push(node);
    stack.push({ indent, node });
  }
  return root;
}
