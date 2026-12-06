import type { Platform, RawSnapshot, Selector } from '../core/types.js';

/**
 * Interface única de driver (AGT-101). Mobile e web a implementam sem casos especiais:
 * o agente nunca sabe se fala com Appium ou Playwright.
 */
export interface Driver {
  readonly platform: Platform;
  readonly target: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  snapshot(): Promise<RawSnapshot>;
  tap(selector: Selector): Promise<void>;
  type(selector: Selector, text: string): Promise<void>;
  /** Toca teclas de um teclado virtual pelo rótulo (G1: teclado embaralhado). */
  typeOnKeypad(keys: string): Promise<void>;
  scroll(direction: 'up' | 'down'): Promise<void>;
  back(): Promise<void>;
  /** Volta ao início do app (relaunch ou URL inicial). */
  restart(): Promise<void>;
  /** Captura de tela. Com `mask`, os elementos sensíveis saem tarjados de preto (LGPD). */
  screenshot(mask?: ScreenshotMask): Promise<Buffer>;
  /** Registro de rede da sessão (só caminho, sem query nem corpo): base da causa provável. */
  networkLog?(): NetworkEntry[];
  /** Teste de caos: falhas injetadas só nas requisições desta sessão de teste. */
  injectFaults?(rules: FaultRule[]): Promise<void>;
  clearFaults?(): Promise<void>;
  /** Web: violações de acessibilidade (axe-core) da tela atual. */
  accessibilityViolations?(): Promise<A11yViolation[]>;
  /** BrowserStack: marca a sessão como passed/failed com o motivo (já mascarado). */
  reportStatus?(status: 'passed' | 'failed', reason: string): Promise<void>;
  /** Minutos de device consumidos nesta sessão (para rateio de custo). */
  elapsedMinutes(): number;
  /** Eventos coletados pelo driver: console, HTTP 4xx/5xx, crash. */
  drainEvents(): DriverEvent[];
}

export interface DriverEvent {
  kind: 'console' | 'http' | 'crash';
  detail: string;
  at: number;
}

export interface ScreenshotMask {
  selectors: Selector[];
  rects: [number, number, number, number][];
}

export interface NetworkEntry {
  method: string;
  path: string;
  status: number; // 0 = falhou sem resposta (timeout, conexão)
  ms: number;
  at: number;
  erro?: string;
  injetada?: boolean;
}

export interface FaultRule {
  /** Trecho do caminho da requisição, ex.: "/api/investimentos". */
  url: string;
  tipo: 'erro' | 'timeout' | 'lento';
  status?: number;
  atrasoMs?: number;
}

export function parseFaults(spec: string): FaultRule[] {
  // "/api/investimentos=erro500, /api/pix=timeout, /api/saldo=lento3000"
  return spec.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [url, how = 'erro500'] = x.split('=').map((y) => y.trim());
    const m = how.match(/^(erro|timeout|lento)(\d+)?$/);
    if (!m) throw new Error(`Falha inválida: ${x} (use erro500, timeout ou lento3000)`);
    const tipo = m[1] as FaultRule['tipo'];
    return { url, tipo, status: tipo === 'erro' ? Number(m[2] ?? 500) : undefined, atrasoMs: tipo === 'lento' ? Number(m[2] ?? 5000) : undefined };
  });
}

export interface A11yViolation {
  id: string;
  impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  help: string;
  nodes: number;
}

export function selectorToString(s: Selector): string {
  return `${s.type}=${s.value}`;
}
