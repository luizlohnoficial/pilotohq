// Tipos centrais do agente. Tudo o que circula entre percepção, mapa, IA e execução.

export type Platform = 'android' | 'ios' | 'web';

export const SELECTOR_TYPES = [
  'id', 'accessibility_id', 'semantics_label', 'text', 'xpath', 'css', 'test_id', 'role',
] as const;
export type SelectorType = (typeof SELECTOR_TYPES)[number];

export interface Selector {
  type: SelectorType;
  value: string;
}

/** Nó bruto vindo do driver, já em formato comum às três plataformas. */
export interface RawNode {
  role: string;
  label?: string;
  text?: string;
  id?: string;
  editable?: boolean;
  clickable?: boolean;
  heading?: boolean;
  scrollable?: boolean;
  bounds?: [number, number, number, number];
  pkg?: string;
  children: RawNode[];
}

export interface RawSnapshot {
  platform: Platform;
  /** Pacote Android, bundle iOS ou origem web. */
  app?: string;
  root: RawNode;
  takenAt: number;
}

/** Elemento normalizado: o que o agente enxerga e usa. */
export interface UiElement {
  key: string;
  role: string;
  label: string;
  /** Rótulo com números, datas e valores trocados por marcadores. */
  shape: string;
  editable: boolean;
  clickable: boolean;
  heading: boolean;
  selector: Selector;
  fallback?: Selector;
  /** Quantas vezes um item de lista com essa forma apareceu (G8). */
  count?: number;
  /** Teclado virtual: rótulos das teclas (G1). */
  keypad?: string[];
  bounds?: [number, number, number, number];
}

export interface Snapshot {
  platform: Platform;
  app?: string;
  title: string;
  elements: UiElement[];
  tokens: string[];
  signature: string;
  takenAt: number;
  screenshot?: Buffer;
}

export type RecognitionLayer = 'hash' | 'jaccard' | 'phash' | 'embedding' | 'llm' | 'nova';

export interface Recognition {
  screenId: string | null;
  layer: RecognitionLayer;
  confidence: number;
  candidates?: { screenId: string; score: number }[];
}

export type ActionKind = 'tap' | 'type' | 'scroll' | 'back' | 'wait' | 'keypad';

export interface Action {
  kind: ActionKind;
  elementKey?: string;
  selector?: Selector;
  text?: string;
  direction?: 'up' | 'down';
  label?: string;
  /** Diálogo transitório: no spec gerado vira "se aparecer, toca". */
  optional?: boolean;
}

export interface StepRecord {
  index: number;
  screenId: string | null;
  screenName?: string;
  action?: Action;
  layer: RecognitionLayer;
  decidedBy: 'grafo' | 'regra' | 'local' | 'haiku' | 'sonnet' | 'opus' | 'nenhum';
  ms: number;
  costUsd: number;
  note?: string;
}

export interface RunResult {
  runId: string;
  kind: 'mapear' | 'objetivo' | 'explorar' | 'conferir_csv';
  platform: Platform;
  journey?: string;
  objective?: string;
  status: 'passou' | 'falhou' | 'parou_em_seguranca' | 'erro';
  steps: StepRecord[];
  startedAt: number;
  endedAt: number;
  costUsd: number;
  message?: string;
  findings?: Finding[];
  /** Verificações do objetivo (viram expects no spec gerado). */
  assertions?: string[];
  /** economico ou ia_total */
  modo?: string;
}

export interface Finding {
  id: string;
  kind: 'crash' | 'erro_generico' | 'tela_em_branco' | 'lento' | 'saiu_do_app' | 'console' | 'http' | 'acessibilidade' | 'resiliencia';
  screenId: string | null;
  signature: string;
  detail: string;
  steps: Action[];
  occurrences: number;
}

export class AgentError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}
