import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core';
import type { RawSnapshot, Selector } from '../core/types.js';
import { AgentError } from '../core/types.js';
import { parseAriaSnapshot } from '../perception/parse.js';
import type { A11yViolation, Driver, DriverEvent, FaultRule, NetworkEntry, ScreenshotMask } from './driver.js';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { bsStatusScript } from './appium.js';

const AXE_SOURCE = (() => { try { return readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'); } catch { return null; } })();
// mensagens do axe em português
const AXE_PT = (() => { try { return readFileSync(createRequire(import.meta.url).resolve('axe-core/locales/pt_BR.json'), 'utf8'); } catch { return null; } })();

const PW_CLIENT_VERSION = (() => { try { return (JSON.parse(readFileSync(createRequire(import.meta.url).resolve('playwright-core/package.json'), 'utf8')) as { version: string }).version; } catch { return '1.latest'; } })();

/** Driver web (AGT-801): Chrome local ou BrowserStack Automate pelo mesmo código. */
export interface PlaywrightOptions {
  url: string;
  target?: string;
  headless?: boolean;
  executablePath?: string;
  /** BrowserStack Automate: capacidades do endpoint Playwright. */
  browserstack?: { user: string; key: string; caps?: Record<string, unknown>; local?: boolean; localIdentifier?: string; video?: boolean; networkLogs?: boolean; build?: string; project?: string };
  viewport?: { width: number; height: number };
  settleMs?: number;
}

export class PlaywrightDriver implements Driver {
  readonly platform = 'web' as const;
  readonly target: string;
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private startedAt = 0;
  private events: DriverEvent[] = [];
  private net: NetworkEntry[] = [];
  private faults: FaultRule[] = [];
  private routed = false;

  constructor(private opts: PlaywrightOptions) {
    this.target = opts.target ?? (opts.browserstack ? 'bs-web' : 'local-web');
  }

  async start() {
    if (this.page) return;
    if (this.opts.browserstack) {
      const bs = this.opts.browserstack;
      // Capacidades conforme a doc do BrowserStack Automate para Playwright
      const caps = {
        browser: 'chrome', os: 'Windows', os_version: '11',
        project: bs.project ?? 'Agente de testes com IA',
        build: bs.build ?? `agente-web-${new Date().toISOString().slice(0, 10)}`,
        name: 'agente',
        'browserstack.username': bs.user,
        'browserstack.accessKey': bs.key,
        // versão do cliente: o BrowserStack usa para casar requisição e resposta entre versões
        'client.playwrightVersion': PW_CLIENT_VERSION,
        'browserstack.maskCommands': 'setValues, getValues, setCookies, getCookies',
        'browserstack.networkLogs': String(bs.networkLogs ?? false),
        'browserstack.video': String(bs.video ?? true),
        ...(bs.local ? { 'browserstack.local': 'true', ...(bs.localIdentifier ? { 'browserstack.localIdentifier': bs.localIdentifier } : {}) } : {}),
        ...bs.caps,
      };
      this.browser = await chromium.connect(`wss://cdp.browserstack.com/playwright?caps=${encodeURIComponent(JSON.stringify(caps))}`);
    } else {
      this.browser = await chromium.launch({ headless: this.opts.headless ?? true, executablePath: this.opts.executablePath });
    }
    this.context = await this.browser.newContext({ viewport: this.opts.viewport ?? { width: 1280, height: 860 }, locale: 'pt-BR' });
    this.page = await this.context.newPage();
    this.page.on('console', (m) => { if (m.type() === 'error') this.events.push({ kind: 'console', detail: m.text().slice(0, 300), at: Date.now() }); });
    this.page.on('pageerror', (e) => this.events.push({ kind: 'console', detail: `pageerror: ${e.message}`.slice(0, 300), at: Date.now() }));
    this.page.on('response', (r) => { if (r.status() >= 400) this.events.push({ kind: 'http', detail: `${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`, at: Date.now() }); });
    // AGT-1502: registro de rede (método, caminho, status, tempo). Sem query string nem corpo: nada de dado pessoal.
    const started = new WeakMap<object, number>();
    this.page.on('request', (q) => started.set(q, Date.now()));
    const log = (q: import('playwright-core').Request, status: number, erro?: string) => {
      const u = new URL(q.url());
      if (!/^https?:$/.test(u.protocol) || /\.(png|jpe?g|gif|svg|woff2?|css|ico)$/.test(u.pathname)) return;
      const t0 = started.get(q) ?? Date.now();
      this.net.push({ method: q.method(), path: u.pathname, status, ms: Date.now() - t0, at: Date.now(), erro, injetada: this.faults.some((f) => u.pathname.includes(f.url)) || undefined });
      if (this.net.length > 500) this.net.splice(0, this.net.length - 500);
    };
    this.page.on('requestfinished', async (q) => { const r = await q.response().catch(() => null); log(q, r?.status() ?? 0); });
    this.page.on('requestfailed', (q) => log(q, 0, q.failure()?.errorText ?? 'falhou'));
    this.startedAt = Date.now();
    await this.page.goto(this.opts.url, { waitUntil: 'domcontentloaded' });
  }

  private get p(): Page {
    if (!this.page) throw new AgentError('DRIVER', 'Driver web não iniciado');
    return this.page;
  }

  /** Marca a sessão no BrowserStack Automate (executor via page.evaluate, como na doc). */
  async reportStatus(status: 'passed' | 'failed', reason: string) {
    if (!this.opts.browserstack || !this.page) return;
    await this.page.evaluate(() => {}, bsStatusScript(status, reason)).catch(() => {});
  }

  async stop() {
    await this.browser?.close();
    this.browser = undefined; this.page = undefined; this.context = undefined;
  }

  async snapshot(): Promise<RawSnapshot> {
    const yaml = await this.p.locator('body').ariaSnapshot({ timeout: 5000 });
    return { platform: 'web', app: new URL(this.p.url()).host, root: parseAriaSnapshot(yaml), takenAt: Date.now() };
  }

  locate(s: Selector): Locator {
    const p = this.p;
    switch (s.type) {
      case 'role': {
        const [role, ...rest] = s.value.split('|');
        const name = rest.join('|');
        return p.getByRole(role as Parameters<Page['getByRole']>[0], name ? { name, exact: true } : {}).first();
      }
      case 'text': case 'semantics_label': case 'accessibility_id': return p.getByText(s.value, { exact: true }).first();
      case 'test_id': return p.getByTestId(s.value).first();
      case 'id': return p.locator(`[id="${s.value}"]`).first();
      case 'xpath': return p.locator(`xpath=${s.value}`).first();
      case 'css': return p.locator(s.value).first();
    }
  }

  private async settle() {
    await this.p.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
    if (this.opts.settleMs) await this.p.waitForTimeout(this.opts.settleMs);
  }

  async tap(s: Selector) {
    await this.locate(s).click({ timeout: 4000 });
    await this.settle();
  }

  async type(s: Selector, text: string) {
    await this.locate(s).fill(text, { timeout: 4000 });
  }

  async typeOnKeypad(keys: string) {
    for (const k of keys) await this.p.getByRole('button', { name: k, exact: true }).first().click({ timeout: 4000 });
    await this.settle();
  }

  async scroll(direction: 'up' | 'down') {
    await this.p.mouse.wheel(0, direction === 'down' ? 700 : -700);
    await this.p.waitForTimeout(80);
  }

  async back() { await this.p.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {}); }

  async restart() {
    await this.p.goto('about:blank');
    await this.context?.clearCookies();
    await this.p.goto(this.opts.url, { waitUntil: 'domcontentloaded' });
    await this.p.evaluate(() => { try { sessionStorage.clear(); localStorage.clear(); } catch { /* sem storage */ } });
    await this.p.goto(this.opts.url, { waitUntil: 'domcontentloaded' });
  }

  networkLog() { return [...this.net]; }

  /** AGT-1501: injeta falhas só nas requisições desta sessão (o backend real não é tocado). */
  async injectFaults(rules: FaultRule[]) {
    this.faults = rules;
    if (this.routed) return;
    this.routed = true;
    await this.context!.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname;
      const f = this.faults.find((x) => path.includes(x.url));
      if (!f) return route.continue();
      if (f.tipo === 'erro') return route.fulfill({ status: f.status ?? 500, contentType: 'application/json', body: '{"erro":"falha injetada pelo agente"}' });
      if (f.tipo === 'timeout') return route.abort('timedout');
      await new Promise((r) => setTimeout(r, f.atrasoMs ?? 5000));
      return route.continue().catch(() => {});
    });
  }

  async clearFaults() { this.faults = []; }

  async screenshot(mask?: ScreenshotMask) {
    return this.p.screenshot({ mask: mask?.selectors.map((s) => this.locate(s)), maskColor: '#000000' });
  }

  /** AGT-804: acessibilidade básica com axe-core (WCAG 2.1 A e AA). */
  async accessibilityViolations(): Promise<A11yViolation[]> {
    if (!AXE_SOURCE) return [];
    if (!(await this.p.evaluate(() => 'axe' in window))) {
      await this.p.addScriptTag({ content: AXE_SOURCE });
      if (AXE_PT) await this.p.evaluate((loc) => (window as unknown as { axe: { configure: (c: unknown) => void } }).axe.configure({ locale: JSON.parse(loc) }), AXE_PT);
    }
    const r = await this.p.evaluate(async () => {
      const axe = (window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string | null; help: string; nodes: unknown[] }[] }> } }).axe;
      const res = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
      return res.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length }));
    });
    return r as A11yViolation[];
  }
  elapsedMinutes() { return this.startedAt ? (Date.now() - this.startedAt) / 60_000 : 0; }
  drainEvents() { const e = this.events; this.events = []; return e; }
  get currentUrl() { return this.p.url(); }
}
