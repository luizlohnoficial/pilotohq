import { startDemo } from '../../demo/server.js';
import { loadConfig, type AgentConfig } from '../../src/core/config.js';
import { AgentContext } from '../../src/agent/factory.js';
import { FunctionProvider, type Provider } from '../../src/ai/gateway.js';
import type { Db } from '../../src/core/db.js';

export const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';

export async function demoContext(opts: { db?: Db; providers?: Record<string, Provider>; config?: Partial<AgentConfig> } = {}) {
  const demo = await startDemo(0);
  const config = loadConfig('/nao-existe.yaml', {
    banco: 'memory',
    chaveCriptografia: 'chave-de-teste-do-agente',
    alvos: { 'local-web': { tipo: 'playwright', playwright: { url: demo.url, executablePath: CHROME, headless: true } } },
    massa: { cpf: '123.456.789-09', senha: '1357', telefone: '11999991234', chave_pix: 'teste@ailos.coop', valor_minimo: '0,01' },
    otp: { tipo: 'http', url: `${demo.url}otp` },
    seguranca: { fluxosLiberados: [{ id: 'pix_minimo', description: 'Pix de valor mínimo para conta de teste', maxAmountBrl: 0.05 }] },
    ...opts.config,
  });
  const ai = new FunctionProvider('anthropic', () => '{"nome":"Tela"}');
  const ctx = await new AgentContext(config, { db: opts.db, providers: opts.providers ?? { anthropic: ai } }).init();
  return { ctx, demo, ai, close: async () => { await ctx.close(); demo.server.close(); } };
}
