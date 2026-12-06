// Configuração WebdriverIO para rodar os specs mobile que o agente gera (sem IA).
// Local: Appium em 127.0.0.1:4723. BrowserStack: defina BS_USER, BS_KEY e BS_APP (bs://...).
const bs = !!process.env.BS_USER;

export const config: WebdriverIO.Config = {
  runner: 'local',
  specs: ['../.agente/dados/specs/*.android.spec.ts'],
  maxInstances: Number(process.env.PARALELOS ?? 1),
  ...(bs
    ? { hostname: 'hub-cloud.browserstack.com', port: 443, protocol: 'https', path: '/wd/hub', user: process.env.BS_USER, key: process.env.BS_KEY }
    : { hostname: '127.0.0.1', port: 4723, path: '/' }),
  capabilities: [{
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
    'appium:appPackage': 'br.coop.ailos.hml',
    'appium:noReset': true,
    'appium:waitForIdleTimeout': 100,
    ...(bs ? { 'appium:app': process.env.BS_APP, 'bstack:options': {
      deviceName: 'Samsung Galaxy S23', osVersion: '14.0', projectName: 'Agente de testes com IA', buildName: process.env.BUILD_APP,
      appiumVersion: '2.19.0',                                        // versão exata (doc: "2.x" não existe)
      maskCommands: 'setValues, getValues, setCookies, getCookies',   // LGPD: digitação e leitura mascaradas
      appiumLogs: false,                                              // o log do Appium não é mascarável
      ...(process.env.BS_LOCAL_ID ? { local: true, localIdentifier: process.env.BS_LOCAL_ID } : {}),
    } } : {}),
  }],
  // marca a sessão no BrowserStack com o resultado do spec
  afterTest: async (_t: unknown, _c: unknown, r: { passed: boolean; error?: Error }) => {
    if (!bs) return;
    const reason = r.passed ? 'passou' : String(r.error?.message ?? 'falhou').slice(0, 200);
    await browser.execute(`browserstack_executor: ${JSON.stringify({ action: 'setSessionStatus', arguments: { status: r.passed ? 'passed' : 'failed', reason } })}`);
  },
  framework: 'mocha',
  mochaOpts: { timeout: 120_000 },
  reporters: ['spec'],
};
