import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { buildCapabilities, bsStatusScript, BS_MASK_COMMANDS } from '../../src/drivers/appium.js';
import { appExpirando, markSession } from '../../src/integrations/browserstack.js';
import { applySettings } from '../../src/core/settings.js';

/** Conformidade com a documentação do BrowserStack (App Automate e Automate). */
describe('BrowserStack conforme a documentação', () => {
  const base = { platform: 'android' as const, appId: 'br.coop.ailos.hml', app: 'bs://abc' };
  it('capacidades W3C: tudo do BrowserStack dentro de bstack:options, versão exata do Appium e LGPD', () => {
    const caps = buildCapabilities({ ...base, browserstack: { user: 'u', key: 'k', device: 'Google Pixel 8', osVersion: '14.0' } });
    const o = caps['bstack:options'] as Record<string, unknown>;
    expect(o).toMatchObject({ userName: 'u', accessKey: 'k', deviceName: 'Google Pixel 8', osVersion: '14.0', maskCommands: BS_MASK_COMMANDS, appiumLogs: false, networkLogs: false, video: true });
    expect(o.appiumVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(o).not.toHaveProperty('local');
    expect(caps).not.toHaveProperty('appium:deviceName');
    expect(Object.keys(caps).filter((k) => k.startsWith('browserstack.'))).toEqual([]);
  });
  it('setSessionStatus com motivo mascarado e até 256 caracteres', () => {
    const s = bsStatusScript('failed', 'CPF 123.456.789-09 recusado ' + 'x'.repeat(400));
    expect(s.startsWith('browserstack_executor: ')).toBe(true);
    const j = JSON.parse(s.slice('browserstack_executor: '.length));
    expect(j.action).toBe('setSessionStatus');
    expect(j.arguments.status).toBe('failed');
    expect(j.arguments.reason.length).toBeLessThanOrEqual(256);
    expect(j.arguments.reason).not.toContain('123.456.789-09');
  });
  it('alvos herdam versão e evidências da integração', () => {
    const cfg = applySettings({ alvos: {}, ia: { teto: { dailyUsd: 1, monthlyUsd: 1 } }, custos: { devices: {} }, limites: {}, painel: {} } as never, {
      integracoes: { browserstack: { user: 'u', key: 'k', appiumVersion: '3.9.0', depuracao: { video: false } } },
      alvos: { 'bs-android': { tipo: 'appium', appium: { platform: 'android', appId: 'x', browserstack: {} } }, 'bs-web': { tipo: 'playwright', playwright: { url: 'https://hml', browserstack: {} } } } as never,
    });
    expect(cfg.alvos['bs-android'].appium!.browserstack).toMatchObject({ user: 'u', appiumVersion: '3.9.0', video: false });
    expect(cfg.alvos['bs-web'].playwright!.browserstack).toMatchObject({ user: 'u', video: false });
    expect(cfg.alvos['bs-web'].playwright!.browserstack).not.toHaveProperty('appiumVersion');
  });
  it('marca sessão por REST (PUT sessions/{id}.json) e avisa retenção de 30 dias', async () => {
    const calls: string[] = [];
    const srv = createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { calls.push(`${q.method} ${q.url} ${b}`); r.end('{}'); }); });
    await new Promise<void>((ok) => srv.listen(0, ok));
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    await markSession({ user: 'u', key: 'k' }, 'abc123', 'passed', 'ok', 'app', url);
    await markSession({ user: 'u', key: 'k' }, 'web1', 'failed', 'x', 'web', url);
    srv.close();
    expect(calls[0]).toBe('PUT /app-automate/sessions/abc123.json {"status":"passed","reason":"ok"}');
    expect(calls[1]).toMatch(/^PUT \/automate\/sessions\/web1\.json/);
    expect(appExpirando(new Date(Date.now() - 27 * 86_400_000).toISOString())).toBe(true);
    expect(appExpirando(new Date().toISOString())).toBe(false);
  });
});
