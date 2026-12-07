import { describe, expect, it } from 'vitest';
import { findPii, mask } from '../../src/ai/mask.js';
import { AiGateway, BudgetExceeded, FunctionProvider, priceOf, DEFAULT_PRICES, DEFAULT_ROUTES } from '../../src/ai/gateway.js';
import { Ledger, ratePerMinute } from '../../src/costs/ledger.js';
import { MemoryDb } from '../../src/core/db.js';
import { SafetyPolicy } from '../../src/safety/policy.js';
import { normalize } from '../../src/perception/normalize.js';
import { parseAriaSnapshot } from '../../src/perception/parse.js';
import type { Screen } from '../../src/map/store.js';
import { checkBudgetAlerts } from '../../src/integrations/azure.js';
import { loadConfig } from '../../src/core/config.js';

const snap = (yaml: string) => normalize({ platform: 'web', app: 'localhost', root: parseAriaSnapshot(yaml), takenAt: 0 });

describe('mascaramento LGPD', () => {
  it('mascara CPF, CNPJ, cartão, telefone, e-mail, valores, conta e dados da massa', () => {
    const { text } = mask('Maria Silva, CPF 123.456.789-09, CNPJ 12.345.678/0001-90, cartão 4111 1111 1111 1111, (11) 99999-1234, maria@x.com, saldo R$ 1.234,56, conta 12345-6', { knownValues: ['Maria Silva'] });
    expect(text).toBe('[DADO], CPF [CPF], CNPJ [CNPJ], cartão [CARTAO], [TELEFONE], [EMAIL], saldo R$ [VALOR], conta [NUM]');
    expect(findPii(text)).toBeNull();
  });
  it('não mexe em texto comum nem em números curtos', () => {
    expect(mask('Passo 3 de 4: tocar em Continuar').text).toBe('Passo 3 de 4: tocar em Continuar');
  });
});

describe('gateway de IA', () => {
  const make = (fn: (m: string) => string, budget = { dailyUsd: 1, monthlyUsd: 10 }) => {
    const db = new MemoryDb();
    const ledger = new Ledger(db);
    const haiku = new FunctionProvider('anthropic', (r) => fn(r.model));
    const local = new FunctionProvider('local', () => 'não sei');
    const gw = new AiGateway(db, ledger, { anthropic: haiku, local }, undefined, budget);
    return { db, ledger, gw, haiku, local };
  };

  it('sobe a escada (local → Haiku) quando a resposta é inválida e grava custo por jornada', async () => {
    const { gw, ledger, local } = make(() => '{"nome":"Área Pix"}');
    const r = await gw.ask({ task: 'nomear_tela', system: 's', prompt: 'p', journey: 'Pix', runId: 'r1', validate: (t) => t.includes('nome') });
    expect(r.tier).toBe('haiku');
    expect(local.calls).toHaveLength(1);
    const e = await ledger.entries({ kind: 'ia' });
    expect(e.map((x) => x.tier)).toEqual(['local', 'haiku']);
    expect(e.every((x) => x.journey === 'Pix')).toBe(true);
  });

  it('cacheia: a mesma pergunta não chama a IA de novo', async () => {
    const { gw, haiku } = make(() => '{"ok":true}');
    await gw.ask({ task: 'planejar', system: 's', prompt: 'p' });
    const again = await gw.ask({ task: 'planejar', system: 's', prompt: 'p' });
    expect(again.cached).toBe(true);
    expect(haiku.calls).toHaveLength(1);
  });

  it('mascara antes de enviar', async () => {
    const { gw, haiku } = make(() => '{}');
    await gw.ask({ task: 'planejar', system: 's', prompt: 'CPF 123.456.789-09 saldo R$ 50,00' });
    expect(haiku.calls[0].prompt).toBe('CPF [CPF] saldo R$ [VALOR]');
  });

  it('modelo sem preço e preço parcial na configuração não zeram o gasto', async () => {
    const db = new MemoryDb(); const ledger = new Ledger(db);
    const p = new FunctionProvider('anthropic', () => '{"ok":true}');
    const rotas = { ...DEFAULT_ROUTES, planejar: [{ provider: 'anthropic', model: 'modelo-novo' }], asserir: [{ provider: 'anthropic', model: 'claude-haiku-5-5' }] };
    const gw = new AiGateway(db, ledger, { anthropic: p }, rotas, { dailyUsd: 1, monthlyUsd: 10 }, { 'outro-modelo': { input: 1, output: 1, cacheRead: 1 } });
    await gw.ask({ task: 'planejar', system: 's', prompt: 'um pedido' });
    const novo = await ledger.spent('ia', 0);
    expect(novo).toBeGreaterThan(0);
    await gw.ask({ task: 'asserir', system: 's', prompt: 'outro pedido' });
    expect(await ledger.spent('ia', 0)).toBeGreaterThan(novo); // o Haiku segue com o preço padrão
  });

  it('abre o circuito quando o teto é atingido', async () => {
    const { gw, ledger } = make(() => '{}', { dailyUsd: 0.001, monthlyUsd: 1 });
    await ledger.record({ kind: 'ia', usd: 0.002 });
    await expect(gw.ask({ task: 'planejar', system: 's', prompt: 'outra' })).rejects.toBeInstanceOf(BudgetExceeded);
    expect(gw.circuitOpen).toBe(true);
  });

  it('preço por modelo com cache de prompt', () => {
    expect(priceOf('claude-haiku-5-5', { text: '', inputTokens: 2000, outputTokens: 150, cachedInputTokens: 0 })).toBeCloseTo(0.000275, 9);
    expect(priceOf('claude-sonnet-5-5', { text: '', inputTokens: 0, outputTokens: 0, cachedInputTokens: 1_000_000 })).toBeCloseTo(0.1, 9);
    expect(priceOf('local', { text: '', inputTokens: 1e6, outputTokens: 1e6, cachedInputTokens: 0 })).toBe(0);
    // modelo de nuvem sem preço cadastrado não sai de graça: conta pelo mais caro da tabela
    expect(priceOf('modelo-novo', { text: '', inputTokens: 0, outputTokens: 1e6, cachedInputTokens: 0 }, DEFAULT_PRICES, { nuvem: true })).toBe(20);
  });
});

describe('custos', () => {
  it('rateia o plano do BrowserStack por minuto', () => {
    expect(ratePerMinute({ monthlyPerParallel: 199, parallels: 1, usableMinutesPerParallel: 22 * 8 * 60 * 0.6 })).toBeCloseTo(0.0314, 4);
    expect(ratePerMinute({ perMinute: 0.002 })).toBe(0.002);
  });

  it('custo por jornada, por teste e CSV', async () => {
    const l = new Ledger(new MemoryDb());
    await l.record({ kind: 'device', usd: 0.06, runId: 'a', journey: 'Pix e pagamentos' });
    await l.record({ kind: 'ia', usd: 0.0003, runId: 'a', journey: 'Pix e pagamentos', task: 'decidir_acao', tier: 'haiku' });
    await l.record({ kind: 'device', usd: 0.04, runId: 'b', journey: 'Pix e pagamentos' });
    await l.record({ kind: 'device', usd: 0.05, runId: 'c', journey: 'Cartões' });
    const j = await l.byJourney();
    expect(j[0]).toMatchObject({ journey: 'Pix e pagamentos', runs: 2, aiCalls: 1 });
    expect(j[0].perTest).toBeCloseTo(0.05015, 6);
    expect(Ledger.toCsv(await l.entries()).split('\n')).toHaveLength(5);
  });

  it('alerta de orçamento em 80% e 100%, uma vez por mês', async () => {
    const db = new MemoryDb();
    const l = new Ledger(db);
    const cfg = loadConfig('/nao-existe.yaml', { custos: { devices: {}, orcamentoMensalUsd: 10 } });
    await l.record({ kind: 'device', usd: 8.5 });
    expect(await checkBudgetAlerts(db, l, cfg)).toEqual([80]);
    expect(await checkBudgetAlerts(db, l, cfg)).toEqual([]);
    await l.record({ kind: 'ia', usd: 2 });
    expect(await checkBudgetAlerts(db, l, cfg)).toEqual([100]);
  });
});

describe('política de segurança', () => {
  const policy = new SafetyPolicy();
  policy.cfg = { ...policy.cfg, allowedFlows: [{ id: 'pix_minimo', description: 'Pix mínimo', maxAmountBrl: 0.05 }] };
  const review = snap('- heading "Revise o Pix"\n- text: Valor R$ 0,01\n- button "Confirmar Pix"\n- button "Cancelar"');
  const screen = { id: 's', tags: ['confirmacao_transacao'], elements: [] } as unknown as Screen;
  const tap = (label: string) => ({ kind: 'tap' as const, label });

  it('bloqueia confirmação no crawler e na exploração', () => {
    expect(policy.check(tap('Confirmar Pix'), review, screen, { mode: 'mapear' }).allow).toBe(false);
    expect(policy.check(tap('Confirmar Pix'), review, screen, { mode: 'explorar' }).allow).toBe(false);
    expect(policy.check(tap('Cancelar'), review, screen, { mode: 'mapear' }).allow).toBe(true);
  });
  it('libera só fluxo da lista e só até o valor máximo', () => {
    expect(policy.check(tap('Confirmar Pix'), review, screen, { mode: 'objetivo' }).allow).toBe(false);
    expect(policy.check(tap('Confirmar Pix'), review, screen, { mode: 'objetivo', flowId: 'pix_minimo', amountBrl: 0.01 }).allow).toBe(true);
    expect(policy.check(tap('Confirmar Pix'), review, screen, { mode: 'objetivo', flowId: 'pix_minimo', amountBrl: 5 }).allow).toBe(false);
    expect(policy.check(tap('Confirmar Pix'), review, screen, { mode: 'objetivo', flowId: 'outro', amountBrl: 0.01 }).allow).toBe(false);
  });
  it('"Pagar" na home navega; na revisão conclui', () => {
    const home = snap('- heading "Início"\n- text: Saldo R$ 10,00\n- button "Pagar"\n- button "Pix"');
    expect(policy.check(tap('Pagar'), home, undefined, { mode: 'mapear' }).allow).toBe(true);
    expect(policy.looksLikeConfirmation(home)).toBe(false);
    const rev = snap('- heading "Confira os dados"\n- text: Valor R$ 10,00\n- button "Pagar"');
    expect(policy.check(tap('Pagar'), rev, undefined, { mode: 'mapear' }).allow).toBe(false);
  });
  it('na tela de senha, mapear e explorar não apagam nem tocam dígitos', () => {
    const senha = snap('- heading "Digite sua senha"\n- button "1"\n- button "2"\n- button "Apagar"\n- button "Entrar"');
    for (const l of ['Apagar', '1']) expect(policy.check(tap(l), senha, undefined, { mode: 'explorar' }).allow, l).toBe(false);
    expect(policy.check(tap('Entrar'), senha, undefined, { mode: 'explorar' }).allow).toBe(true);
    expect(policy.check(tap('1'), snap('- heading "Quanto você quer pagar?"\n- button "1"'), undefined, { mode: 'explorar' }).allow).toBe(true);
  });
  it('aborta em produção', () => {
    expect(() => policy.assertEnvironment('br.coop.ailos')).toThrow(/produção/);
    expect(() => policy.assertEnvironment('br.coop.ailos.hml')).not.toThrow();
    expect(() => policy.assertEnvironment('sistema.qualquer.com')).toThrow(/homologação/);
  });
  it('sem saber o app, não começa', () => {
    expect(() => policy.assertEnvironment(undefined)).toThrow(/homologação/);
    expect(() => policy.assertEnvironment('')).toThrow(/homologação/);
  });
  it('confere a lista por segmento do host ou pacote, não por pedaço do nome', () => {
    for (const ok of ['localhost', '127.0.0.1:4300', 'localhost:8080', 'br.coop.ailos.hml', 'app-hml.ailos.coop.br', 'homologacao.ailos.coop.br', 'qa.sistema.com', 'staging.x.com', 'demo.ailos'])
      expect(() => policy.assertEnvironment(ok), ok).not.toThrow();
    for (const nao of ['aquarela.com.br', 'html.exemplo.com', 'demonstrativo.com', 'sistema.qualquer.com'])
      expect(() => policy.assertEnvironment(nao), nao).toThrow(/homologação/);
  });
  it('no meio da execução, só produção aborta: diálogo do sistema não derruba o teste', () => {
    expect(() => policy.assertEnvironment('com.android.permissioncontroller', { inicial: false })).not.toThrow();
    expect(() => policy.assertEnvironment(undefined, { inicial: false })).not.toThrow();
    expect(() => policy.assertEnvironment('app.ailos.coop.br', { inicial: false })).toThrow(/produção/);
  });
});
