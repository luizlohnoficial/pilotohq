import type { Db } from '../core/db.js';
import type { Platform, Selector, Snapshot, UiElement } from '../core/types.js';
import { Lru, metrics } from '../core/metrics.js';

/** Grafo de telas versionado (AGT-204). */

export type CsvStatus = 'confirmado' | 'divergente' | 'novo' | 'nao_encontrado';

export interface ScreenElement {
  id: string;
  name: string;
  role: string;
  label: string;
  shape?: string;
  selector: Selector;
  fallback?: Selector;
  editable: boolean;
  clickable: boolean;
  action?: string;
  targetScreenId?: string;
  synonyms: string[];
  sample?: string;
  sensitive: boolean;
  blocked: boolean;
  keypad?: string[];
  source: 'crawler' | 'csv';
  csvStatus?: CsvStatus;
  /** Regras do campo lidas do código do app (máscara, tamanho, mensagens do validador). */
  regras?: import('../code/flutter.js').FieldRules;
}

export interface Screen {
  id: string;
  name: string;
  description?: string;
  platform: Platform;
  journey?: string;
  signature: string;
  tokens: string[];
  title: string;
  /** Ex.: confirmacao_transacao, sensivel, inicio. */
  tags: string[];
  /** Rótulos que, presentes juntos, identificam a tela sem dúvida (vindos do CSV). */
  anchors: string[];
  dhash?: string;
  /** Outras assinaturas já reconhecidas como esta tela (cache de reconhecimento: viram hash exato). */
  knownSignatures?: string[];
  elements: ScreenElement[];
  source: 'crawler' | 'csv';
  firstBuild?: string;
  lastBuild?: string;
  visits: number;
  updatedAt: number;
  lastStatus?: 'ok' | 'falha' | 'nao_testada';
  /** Onde a tela está no código do app (mapeamento pelo código, E17). */
  codigo?: { classe: string; arquivo: string; rotas: string[] };
}

export interface Transition {
  from: string;
  elementId: string;
  to: string;
  kind: 'tap' | 'type' | 'back';
  count: number;
  avgMs: number;
  lastBuild?: string;
}

export interface ScreenVersion {
  screenId: string;
  build: string;
  signature: string;
  elementIds: string[];
  at: number;
}

export interface MapDiff {
  added: string[];
  removed: string[];
  changed: { screenId: string; addedElements: string[]; removedElements: string[] }[];
}

const S = 'screens';
const T = 'transitions';
const V = 'screen_versions';

export function slug(s: string): string {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
    .slice(0, 48) || 'tela';
}

export function elementFromUi(e: UiElement): ScreenElement {
  return {
    id: e.key, name: e.label || e.shape, role: e.role, label: e.label, shape: e.shape,
    selector: e.selector, fallback: e.fallback, editable: e.editable, clickable: e.clickable,
    synonyms: [], sensitive: false, blocked: false, keypad: e.keypad, source: 'crawler',
  };
}

export class MapStore {
  private cache = new Map<string, Screen>();
  private loaded = false;
  private trans: Map<string, Transition> | null = null;
  private transAt = 0;
  private sigIndex = new Map<string, string>();
  private paths = new Lru<Transition[] | null>(5000);
  /** Sobe a cada mudança no mapa; invalida os caches que dependem dele. */
  version = 0;
  constructor(private db: Db) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    for (const s of await this.db.list<Screen>(S)) { this.cache.set(s.id, s); this.index(s); }
    this.loaded = true;
  }

  async screens(platform?: Platform): Promise<Screen[]> {
    await this.load();
    return [...this.cache.values()].filter((s) => !platform || s.platform === platform);
  }

  async get(id: string): Promise<Screen | undefined> {
    await this.load();
    return this.cache.get(id);
  }

  private index(s: Screen) {
    this.sigIndex.set(`${s.platform}|${s.signature}`, s.id);
    for (const k of s.knownSignatures ?? []) this.sigIndex.set(`${s.platform}|${k}`, s.id);
  }

  /** O(1): assinatura principal ou já conhecida. */
  async bySignature(platform: Platform, signature: string): Promise<Screen | undefined> {
    await this.load();
    const id = this.sigIndex.get(`${platform}|${signature}`);
    return id ? this.cache.get(id) : undefined;
  }

  /** Guarda uma assinatura reconhecida por camada cara: na próxima vez, é hash exato. */
  async rememberSignature(screenId: string, signature: string): Promise<void> {
    const s = await this.get(screenId);
    if (!s || s.signature === signature || s.knownSignatures?.includes(signature)) return;
    s.knownSignatures = [...(s.knownSignatures ?? []), signature].slice(-30);
    await this.save(s);
  }

  async save(screen: Screen): Promise<void> {
    await this.load();
    screen.updatedAt = Date.now();
    this.cache.set(screen.id, screen);
    this.index(screen);
    this.version++;
    this.paths.clear();
    await this.db.put(S, screen.id, screen);
  }

  async remove(id: string): Promise<void> {
    this.cache.delete(id);
    await this.db.delete(S, id);
  }

  /** Cria uma tela nova a partir de uma leitura. O id é estável: plataforma + nome. */
  async createFromSnapshot(snap: Snapshot, name: string, build?: string, extra: Partial<Screen> = {}): Promise<Screen> {
    const existing = await this.screens(snap.platform);
    let id = `${snap.platform}.${slug(name)}`;
    let n = 2;
    while (existing.some((s) => s.id === id)) id = `${snap.platform}.${slug(name)}_${n++}`;
    const screen: Screen = {
      id, name, platform: snap.platform, signature: snap.signature, tokens: snap.tokens, title: snap.title,
      tags: [], anchors: [], elements: snap.elements.map(elementFromUi), source: 'crawler',
      firstBuild: build, lastBuild: build, visits: 1, updatedAt: Date.now(), ...extra,
    };
    await this.save(screen);
    return screen;
  }

  /** Atualiza elementos vistos de novo, sem apagar o que veio do CSV. */
  async mergeSnapshot(screen: Screen, snap: Snapshot, build?: string): Promise<Screen> {
    const byId = new Map(screen.elements.map((e) => [e.id, e]));
    for (const ui of snap.elements) {
      const cur = byId.get(ui.key) ?? screen.elements.find((e) => e.label && e.label === ui.label && e.role === ui.role);
      if (cur) {
        if (cur.source === 'crawler') { cur.selector = ui.selector; cur.fallback = ui.fallback; }
        cur.keypad = ui.keypad ?? cur.keypad;
      } else {
        screen.elements.push(elementFromUi(ui));
      }
    }
    screen.visits++;
    if (build) screen.lastBuild = build;
    await this.save(screen);
    return screen;
  }

  async addTransition(from: string, elementId: string, to: string, kind: Transition['kind'], ms: number, build?: string) {
    const id = `${from}|${elementId}|${to}`;
    await this.transitions();
    const cur = this.trans!.get(id);
    const t: Transition = cur
      ? { ...cur, count: cur.count + 1, avgMs: Math.round((cur.avgMs * cur.count + ms) / (cur.count + 1)), lastBuild: build ?? cur.lastBuild }
      : { from, elementId, to, kind, count: 1, avgMs: Math.round(ms), lastBuild: build };
    await this.db.put(T, id, t);
    this.trans!.set(id, t);
    if (!cur) { this.version++; this.paths.clear(); }
  }

  /** Transições com cache (o BFS roda a cada passo); recarrega a cada 60 s para ver outros processos. */
  async transitions(): Promise<Transition[]> {
    if (!this.trans || Date.now() - this.transAt > 60_000) {
      const fresh = new Map((await this.db.list<Transition>(T)).map((t) => [`${t.from}|${t.elementId}|${t.to}`, t]));
      if (this.trans && fresh.size !== this.trans.size) { this.version++; this.paths.clear(); }
      this.trans = fresh;
      this.transAt = Date.now();
    }
    return [...this.trans.values()];
  }

  /** Caminho mais curto (BFS) entre duas telas, como lista de transições. */
  async path(from: string, to: string, avoid?: (t: Transition) => boolean): Promise<Transition[] | null> {
    if (from === to) return [];
    await this.transitions();
    if (!avoid) {
      const key = `${from}|${to}`;
      const hit = this.paths.get(key);
      if (hit !== undefined) { metrics.caminho.cache++; return hit; }
      metrics.caminho.calculado++;
      const p = await this.computePath(from, to, () => false);
      this.paths.set(key, p);
      return p;
    }
    return this.computePath(from, to, avoid);
  }

  private async computePath(from: string, to: string, avoid: (t: Transition) => boolean): Promise<Transition[] | null> {
    const all = (await this.transitions()).filter((t) => t.kind !== 'back' && t.from !== t.to && !avoid(t));
    const out = new Map<string, Transition[]>();
    for (const t of all) {
      if (!out.has(t.from)) out.set(t.from, []);
      out.get(t.from)!.push(t);
    }
    for (const list of out.values()) list.sort((a, b) => b.count - a.count || a.avgMs - b.avgMs);
    const prev = new Map<string, Transition>();
    const seen = new Set([from]);
    const queue = [from];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const t of out.get(cur) ?? []) {
        if (seen.has(t.to)) continue;
        seen.add(t.to);
        prev.set(t.to, t);
        if (t.to === to) {
          const pathOut: Transition[] = [];
          let x = to;
          while (x !== from) { const p = prev.get(x)!; pathOut.unshift(p); x = p.from; }
          return pathOut;
        }
        queue.push(t.to);
      }
    }
    return null;
  }

  /** Grava a versão de cada tela para um build (AGT-204/208). */
  async snapshotBuild(build: string): Promise<number> {
    const list = await this.screens();
    for (const s of list) {
      await this.db.put<ScreenVersion>(V, `${s.id}@${build}`, {
        screenId: s.id, build, signature: s.signature, elementIds: s.elements.map((e) => e.id).sort(), at: Date.now(),
      });
    }
    return list.length;
  }

  async diff(buildA: string, buildB: string): Promise<MapDiff> {
    const all = await this.db.list<ScreenVersion>(V);
    const a = new Map(all.filter((v) => v.build === buildA).map((v) => [v.screenId, v]));
    const b = new Map(all.filter((v) => v.build === buildB).map((v) => [v.screenId, v]));
    const diff: MapDiff = { added: [], removed: [], changed: [] };
    for (const id of b.keys()) if (!a.has(id)) diff.added.push(id);
    for (const id of a.keys()) if (!b.has(id)) diff.removed.push(id);
    for (const [id, vb] of b) {
      const va = a.get(id);
      if (!va || va.signature === vb.signature) continue;
      const ea = new Set(va.elementIds), eb = new Set(vb.elementIds);
      diff.changed.push({
        screenId: id,
        addedElements: [...eb].filter((x) => !ea.has(x)),
        removedElements: [...ea].filter((x) => !eb.has(x)),
      });
    }
    return diff;
  }

  async startScreen(platform: Platform): Promise<Screen | undefined> {
    return (await this.screens(platform)).find((s) => s.tags.includes('inicio'));
  }
}
