import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/core/config.js';
import { AgentContext } from '../../src/agent/factory.js';
import { MemoryDb } from '../../src/core/db.js';
import { runObjective } from '../../src/agent/objective.js';
import { normalize } from '../../src/perception/normalize.js';
import { parseAriaSnapshot } from '../../src/perception/parse.js';
import { FakeDriver } from '../fake-driver.js';
import { FunctionProvider } from '../../src/ai/gateway.js';
import { probableCause } from '../../src/agent/rca.js';

const SCREENS = {
  inicio: '- heading "Início"\n- button "Cartões"\n- button "Pix"',
  cartoes: '- heading "Seus cartões"\n- button "Ver fatura"\n- button "Voltar"',
  fatura: '- heading "Fatura atual"\n- text: Vencimento 10/12\n- button "Voltar"',
};
const snap = (k: keyof typeof SCREENS) => normalize({ platform: 'web', app: 'localhost', root: parseAriaSnapshot(SCREENS[k]), takenAt: 0 });

async function setup(nav: Record<string, string>, extra: { permitirImagens?: boolean; provider?: FunctionProvider } = {}) {
  const driver = new FakeDriver(SCREENS, nav, 'inicio');
  const cfg = loadConfig('/x.yaml', { banco: 'memory', chaveCriptografia: 'k', ...(extra.permitirImagens !== undefined ? { ia: { teto: { dailyUsd: 1, monthlyUsd: 5 }, permitirImagens: extra.permitirImagens } } : {}) });
  const ctx = await new AgentContext(cfg, { db: new MemoryDb(), drivers: { fake: driver }, providers: extra.provider ? { anthropic: extra.provider } : undefined }).init();
  const a = await ctx.store.createFromSnapshot(snap('inicio'), 'Início'); a.tags.push('inicio'); await ctx.store.save(a);
  const b = await ctx.store.createFromSnapshot(snap('cartoes'), 'Seus cartões');
  const c = await ctx.store.createFromSnapshot(snap('fatura'), 'Fatura atual');
  await ctx.store.addTransition(a.id, 'button:cartões', b.id, 'tap', 10);
  await ctx.store.addTransition(b.id, 'button:ver fatura', c.id, 'tap', 10);
  return { ctx, driver, s: await ctx.session('fake') };
}

describe('laço do modo econômico', () => {
  it('segue o grafo até o destino', async () => {
    const { s } = await setup({ 'inicio:Cartões': 'cartoes', 'cartoes:Ver fatura': 'fatura' });
    const r = await runObjective(s, 'Abrir a fatura atual');
    expect(r.status).toBe('passou');
  });

  it('AGT-1504: detecta ciclo (o botão não leva aonde o mapa diz) e para cedo, sem esperar 40 passos', async () => {
    const { s, driver } = await setup({ 'inicio:Cartões': 'cartoes' }); // "Ver fatura" quebrado: fica na mesma tela
    const r = await runObjective(s, 'Abrir a fatura atual');
    expect(r.status).toBe('falhou');
    expect(r.message).toMatch(/[Cc]iclo/);
    expect(driver.taps.filter((t) => t === 'cartoes:Ver fatura').length).toBeLessThanOrEqual(3 * 4);
    expect(r.steps.length).toBeLessThan(40);
  });
});

describe('verificação visual (AGT-1503)', () => {
  it('desligada pela política de dados: não manda imagem e explica', async () => {
    const p = new FunctionProvider('anthropic', () => '{"passou":true}');
    const { s } = await setup({ 'inicio:Cartões': 'cartoes', 'cartoes:Ver fatura': 'fatura' }, { permitirImagens: false, provider: p });
    const r = await runObjective(s, 'Abrir a fatura atual e verificar visualmente que o vencimento aparece inteiro');
    expect(r.status).toBe('falhou');
    expect(r.message).toMatch(/envio de capturas está desligado/);
    expect(p.calls.some((c) => c.image)).toBe(false);
  });
  it('ligada: manda a captura tarjada e usa o veredito', async () => {
    const p = new FunctionProvider('anthropic', (req) => (req.image ? '{"passou":false,"motivo":"texto cortado na direita"}' : '{}'));
    const { s } = await setup({ 'inicio:Cartões': 'cartoes', 'cartoes:Ver fatura': 'fatura' }, { permitirImagens: true, provider: p });
    const r = await runObjective(s, 'Abrir a fatura atual e verificar visualmente que o vencimento aparece inteiro');
    expect(r.status).toBe('falhou');
    expect(r.message).toMatch(/texto cortado/);
    const call = p.calls.find((c) => c.image)!;
    expect(call.image!.subarray(1, 4).toString()).toBe('PNG');
    expect(call.prompt).toMatch(/vencimento aparece inteiro/);
  });
});

describe('causa provável (AGT-1502)', () => {
  it('prioriza erro do servidor, depois sem resposta, depois lentidão, dentro da janela', () => {
    const t = 1_000_000;
    const log = [
      { method: 'GET', path: '/api/antiga', status: 500, ms: 10, at: t - 60_000 },
      { method: 'GET', path: '/api/lenta', status: 200, ms: 4200, at: t - 2000 },
      { method: 'POST', path: '/api/pix', status: 0, ms: 30000, at: t - 1500, erro: 'net::ERR_TIMED_OUT' },
      { method: 'GET', path: '/api/saldo', status: 503, ms: 80, at: t - 900 },
    ];
    expect(probableCause(log, t).resumo).toMatch(/GET \/api\/saldo respondeu 503, 0,9 s antes/);
    expect(probableCause(log.slice(0, 3), t).resumo).toMatch(/POST \/api\/pix ficou sem resposta/);
    expect(probableCause([log[0]], t).resumo).toMatch(/causa provável está no próprio app/);
    expect(probableCause(undefined, t).resumo).toMatch(/Sem registro de rede/);
  });
});
