import { remote } from 'webdriverio';
import type { Platform, RawSnapshot, Selector } from '../core/types.js';
import { AgentError } from '../core/types.js';
import { parseAndroid, parseIos } from '../perception/parse.js';
import type { Driver, DriverEvent, ScreenshotMask } from './driver.js';
import { maskPng } from '../perception/phash.js';
import { safeLog } from '../ai/mask.js';

/**
 * Driver mobile (AGT-102, 103, 104, 701, 702): Appium com UiAutomator2 ou XCUITest,
 * local (celular USB / iPhone no Mac) ou BrowserStack App Automate.
 */
export interface AppiumOptions {
  platform: Exclude<Platform, 'web'>;
  target?: string;
  /** Pacote Android ou bundle id iOS. */
  appId: string;
  /** Caminho do .apk/.ipa (local) ou bs://... (BrowserStack). Omitido = app já instalado. */
  app?: string;
  appActivity?: string;
  deviceName?: string;
  platformVersion?: string;
  udid?: string;
  appiumUrl?: string;
  browserstack?: BsSessionOptions & { user: string; key: string; project?: string; build?: string; sessionName?: string; device?: string; osVersion?: string; extra?: Record<string, unknown> };
  /** Flutter: espera curta pelo ocioso (AGT-104). */
  waitForIdleTimeoutMs?: number;
  extraCaps?: Record<string, unknown>;
}

/**
 * Opções do BrowserStack conforme a documentação oficial (capacidades W3C dentro de bstack:options).
 * Padrões pensados para LGPD: comandos de digitação/leitura mascarados e logs do Appium desligados,
 * porque o BrowserStack não consegue mascarar o log do Appium.
 */
export interface BsSessionOptions {
  /** Versão exata do Appium no BrowserStack (a lista de suportadas está na doc; "2.x" não é aceito). */
  appiumVersion?: string;
  /** Túnel BrowserStack Local (opcional; na Ailos o acesso é por liberação de IPs do BrowserStack). */
  local?: boolean;
  localIdentifier?: string;
  video?: boolean;
  appiumLogs?: boolean;
  deviceLogs?: boolean;
  networkLogs?: boolean;
  /** Segundos sem comando até o BrowserStack encerrar a sessão (padrão do BrowserStack: 90). */
  idleTimeout?: number;
}

/** Valores aceitos em maskCommands (doc "Hide sensitive data"). */
export const BS_MASK_COMMANDS = 'setValues, getValues, setCookies, getCookies';
export const BS_APPIUM_VERSION_PADRAO = '2.19.0';

/** Script do executor do BrowserStack para marcar a sessão; motivo com no máximo 256 caracteres. */
export function bsStatusScript(status: 'passed' | 'failed', reason: string): string {
  return `browserstack_executor: ${JSON.stringify({ action: 'setSessionStatus', arguments: { status, reason: safeLog(reason).replace(/\s+/g, ' ').slice(0, 256) } })}`;
}

type WdioBrowser = Awaited<ReturnType<typeof remote>>;

export function buildCapabilities(o: AppiumOptions): Record<string, unknown> {
  const android = o.platform === 'android';
  const caps: Record<string, unknown> = {
    platformName: android ? 'Android' : 'iOS',
    'appium:automationName': android ? 'UiAutomator2' : 'XCUITest',
    'appium:newCommandTimeout': 300,
    'appium:noReset': true,
    'appium:autoGrantPermissions': android ? false : undefined,
    'appium:disableWindowAnimation': android ? true : undefined,
    'appium:waitForIdleTimeout': o.waitForIdleTimeoutMs ?? 100,
    ...(android ? { 'appium:appPackage': o.appId, 'appium:appActivity': o.appActivity } : { 'appium:bundleId': o.appId }),
    ...(o.app ? { 'appium:app': o.app } : {}),
    ...(o.deviceName ? { 'appium:deviceName': o.deviceName } : {}),
    ...(o.platformVersion ? { 'appium:platformVersion': o.platformVersion } : {}),
    ...(o.udid ? { 'appium:udid': o.udid } : {}),
    ...o.extraCaps,
  };
  if (o.browserstack) {
    caps['bstack:options'] = {
      userName: o.browserstack.user,
      accessKey: o.browserstack.key,
      projectName: o.browserstack.project ?? 'PilotHQ',
      buildName: o.browserstack.build ?? `pilothq-${new Date().toISOString().slice(0, 10)}`,
      sessionName: o.browserstack.sessionName ?? 'pilothq',
      deviceName: o.browserstack.device ?? o.deviceName,
      osVersion: o.browserstack.osVersion ?? o.platformVersion,
      appiumVersion: o.browserstack.appiumVersion || BS_APPIUM_VERSION_PADRAO,
      // LGPD: o que o agente digita (CPF, senha) e lê não aparece nos logs de texto do BrowserStack
      maskCommands: BS_MASK_COMMANDS,
      // o log do Appium não é mascarável: desligado por padrão
      appiumLogs: o.browserstack.appiumLogs ?? false,
      deviceLogs: o.browserstack.deviceLogs ?? false,
      networkLogs: o.browserstack.networkLogs ?? false, // ligar só em investigação
      video: o.browserstack.video ?? true,
      ...(o.browserstack.idleTimeout ? { idleTimeout: o.browserstack.idleTimeout } : {}),
      ...(o.browserstack.local ? { local: true, ...(o.browserstack.localIdentifier ? { localIdentifier: o.browserstack.localIdentifier } : {}) } : {}),
      ...o.browserstack.extra,
    };
    delete caps['appium:deviceName'];
    delete caps['appium:platformVersion'];
  }
  for (const k of Object.keys(caps)) if (caps[k] === undefined) delete caps[k];
  return caps;
}

/** Converte o seletor do mapa para a estratégia do WebdriverIO. */
export function wdioSelector(platform: 'android' | 'ios', s: Selector): string {
  const q = (v: string) => v.replace(/"/g, '\\"');
  switch (s.type) {
    case 'accessibility_id': case 'semantics_label': return `~${s.value}`;
    case 'xpath': return s.value;
    case 'id': case 'test_id':
      return platform === 'android' ? `android=new UiSelector().resourceId("${q(s.value)}")` : `~${s.value}`;
    case 'text':
      return platform === 'android'
        ? `android=new UiSelector().text("${q(s.value)}")`
        : `-ios predicate string:label == "${q(s.value)}" OR value == "${q(s.value)}"`;
    case 'role': {
      const label = s.value.split('|').slice(1).join('|');
      return `~${label}`;
    }
    case 'css': throw new AgentError('SELECTOR', 'Seletor CSS não existe em app nativo');
  }
}

export class AppiumDriver implements Driver {
  readonly platform: 'android' | 'ios';
  readonly target: string;
  private b?: WdioBrowser;
  private bundleId?: string;
  private startedAt = 0;
  private events: DriverEvent[] = [];

  constructor(private o: AppiumOptions) {
    this.platform = o.platform;
    this.target = o.target ?? `${o.browserstack ? 'bs' : 'local'}-${o.platform}`;
  }

  async start() {
    if (this.b) return; // sessão reaproveitada (AGT-103)
    const caps = buildCapabilities(this.o);
    try { await this.connect(caps); } catch (e) {
      // a mensagem do WebdriverIO repete as capacidades, com a chave de acesso: fica só o motivo
      const why = String((e as Error).message ?? e).replace(/ when running[\s\S]*/, '').replace(/please make sure[\s\S]*/, '').trim();
      throw new AgentError('SESSAO', `Não abri sessão ${this.o.browserstack ? 'no BrowserStack' : 'no Appium'}: ${safeLog(why)}`);
    }
    // AGT-104: Flutter anima muito; esperar o "ocioso" padrão custa segundos por passo.
    await this.b!.updateSettings(this.platform === 'android'
      ? { waitForIdleTimeout: this.o.waitForIdleTimeoutMs ?? 100, waitForSelectorTimeout: 0 }
      : { animationCoolOffTimeout: 0, snapshotMaxDepth: 60 }).catch(() => {});
    this.startedAt = Date.now();
  }

  private async connect(caps: Record<string, unknown>) {
    if (this.o.browserstack) {
      this.b = await remote({ protocol: 'https', hostname: 'hub-cloud.browserstack.com', port: 443, path: '/wd/hub', user: this.o.browserstack.user, key: this.o.browserstack.key, capabilities: caps as WebdriverIO.Capabilities, logLevel: 'silent' });
    } else {
      const u = new URL(this.o.appiumUrl ?? 'http://127.0.0.1:4723');
      this.b = await remote({ protocol: u.protocol.replace(':', ''), hostname: u.hostname, port: Number(u.port || 4723), path: u.pathname === '/' ? '/' : u.pathname, capabilities: caps as WebdriverIO.Capabilities, logLevel: 'silent' });
    }
  }

  private get d(): WdioBrowser {
    if (!this.b) throw new AgentError('DRIVER', 'Driver mobile não iniciado');
    return this.b;
  }

  /** Marca a sessão como aprovada/reprovada no painel do BrowserStack (o BrowserStack não sabe o resultado sozinho). */
  async reportStatus(status: 'passed' | 'failed', reason: string) {
    if (!this.o.browserstack || !this.b) return;
    await this.b.execute(bsStatusScript(status, reason)).catch(() => {});
  }

  async stop() {
    await this.b?.deleteSession().catch(() => {});
    this.b = undefined;
    this.bundleId = undefined;
  }

  async snapshot(): Promise<RawSnapshot> {
    const xml = await this.d.getPageSource();
    if (this.platform === 'android') {
      const root = parseAndroid(xml);
      const pkg = await this.d.getCurrentPackage().catch(() => undefined);
      return { platform: 'android', app: pkg, root, takenAt: Date.now() };
    }
    const root = parseIos(xml);
    // O page source do iOS traz só o nome do app, não o bundle id: pergunta ao XCUITest uma vez por sessão.
    // Sem resposta, fica sem app e a política de segurança aborta (não supõe o appId configurado).
    this.bundleId ??= await this.d.execute('mobile: activeAppInfo')
      .then((r) => (r as { bundleId?: string } | undefined)?.bundleId || undefined)
      .catch(() => undefined);
    return { platform: 'ios', app: this.bundleId, root, takenAt: Date.now() };
  }

  private async find(s: Selector) {
    const el = await this.d.$(wdioSelector(this.platform, s));
    await el.waitForExist({ timeout: 4000 });
    return el;
  }

  async tap(s: Selector) { await (await this.find(s)).click(); }

  async type(s: Selector, text: string) {
    const el = await this.find(s);
    await el.click();
    await el.setValue(text);
    if (this.platform === 'android') await this.d.hideKeyboard().catch(() => {});
  }

  async typeOnKeypad(keys: string) {
    for (const k of keys) await this.tap({ type: 'accessibility_id', value: k }).catch(() => this.tap({ type: 'text', value: k }));
  }

  async scroll(direction: 'up' | 'down') {
    const { width, height } = await this.d.getWindowSize();
    if (this.platform === 'android') {
      await this.d.execute('mobile: scrollGesture', { left: width * 0.1, top: height * 0.2, width: width * 0.8, height: height * 0.6, direction, percent: 0.75 });
    } else {
      await this.d.execute('mobile: swipe', { direction: direction === 'down' ? 'up' : 'down' });
    }
  }

  async back() {
    if (this.platform === 'android') { await this.d.back(); return; }
    for (const label of ['Voltar', 'Back', 'voltar']) {
      const el = await this.d.$(`~${label}`);
      if (await el.isExisting()) { await el.click(); return; }
    }
    const { height } = await this.d.getWindowSize();
    await this.d.action('pointer').move({ x: 2, y: Math.round(height / 2) }).down().move({ x: 250, y: Math.round(height / 2), duration: 200 }).up().perform();
  }

  async restart() {
    await this.d.terminateApp(this.o.appId).catch(() => {});
    await this.d.activateApp(this.o.appId);
  }

  async screenshot(mask?: ScreenshotMask) {
    const png = Buffer.from(await this.d.takeScreenshot(), 'base64');
    if (!mask?.rects.length) return png;
    // bounds do Android vêm em pixels; os do iOS em pontos (a captura tem 2x ou 3x)
    const { width } = await this.d.getWindowSize();
    return maskPng(png, mask.rects, this.platform === 'ios' ? undefined : 1, width);
  }
  elapsedMinutes() { return this.startedAt ? (Date.now() - this.startedAt) / 60_000 : 0; }
  drainEvents() { const e = this.events; this.events = []; return e; }
}
