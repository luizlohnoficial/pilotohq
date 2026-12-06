import type { Driver, DriverEvent, ScreenshotMask } from '../src/drivers/driver.js';
import type { RawSnapshot, Selector } from '../src/core/types.js';
import { parseAriaSnapshot } from '../src/perception/parse.js';
import { PNG } from 'pngjs';

/** Driver de teste: telas em ariaSnapshot e um mapa de "toque → próxima tela". */
export class FakeDriver implements Driver {
  readonly platform = 'web' as const;
  readonly target = 'fake';
  current: string;
  taps: string[] = [];
  typed: Record<string, string> = {};
  events: DriverEvent[] = [];
  constructor(public screens: Record<string, string>, public nav: Record<string, string>, public inicio: string) { this.current = inicio; }
  async start() {}
  async stop() {}
  async snapshot(): Promise<RawSnapshot> { return { platform: 'web', app: 'localhost', root: parseAriaSnapshot(this.screens[this.current]), takenAt: Date.now() }; }
  private label(s: Selector) { return s.type === 'role' ? s.value.split('|').slice(1).join('|') : s.value; }
  async tap(s: Selector) {
    const l = this.label(s);
    this.taps.push(`${this.current}:${l}`);
    const next = this.nav[`${this.current}:${l}`];
    if (next) this.current = next;
  }
  async type(s: Selector, text: string) { this.typed[this.label(s)] = text; }
  async typeOnKeypad() {}
  async scroll() {}
  async back() { this.current = this.inicio; }
  async restart() { this.current = this.inicio; }
  async screenshot(_mask?: ScreenshotMask) { const p = new PNG({ width: 18, height: 32 }); p.data.fill(200); return PNG.sync.write(p); }
  elapsedMinutes() { return 0.01; }
  drainEvents() { const e = this.events; this.events = []; return e; }
}
