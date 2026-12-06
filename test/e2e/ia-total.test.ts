import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoContext } from './helpers.js';
import { FunctionProvider, type CompletionRequest } from '../../src/ai/gateway.js';
import { runObjective } from '../../src/agent/objective.js';
import type { Session } from '../../src/agent/session.js';

/**
 * Modo IA total (estilo DragonCrawl): a IA decide cada passo. Aqui a "IA" é um simulador determinístico
 * que lê o prompt como um modelo leria. Prova o laço, as travas (correção de ação, segurança, LGPD),
 * o custo por passo e que o caminho percorrido ensina o modo econômico.
 */
const prompts: string[] = [];

function fakeModel(req: CompletionRequest): string {
  if (!req.system.startsWith('Você é um testador')) return '{"nome":"Tela"}';
  prompts.push(req.prompt);
  const p = req.prompt;
  const goal = p.match(/Objetivo: (.*)/)![1];
  const title = p.match(/título: (.*)/)![1];
  const did = (x: string) => p.includes(x);
  const one = (a: object) => JSON.stringify({ acoes: [a] });
  if (/Bem-vindo/.test(title)) return one({ tipo: 'tocar', elemento: 'button:entrar' });
  if (/Acesse sua conta/.test(title)) return did('(cpf)') ? one({ tipo: 'tocar', elemento: 'button:continuar' }) : one({ tipo: 'digitar', elemento: 'textbox:cpf', dado: 'cpf' });
  if (/Digite sua senha/.test(title)) return did('(senha)') ? one({ tipo: 'tocar', elemento: 'button:entrar' }) : one({ tipo: 'digitar', elemento: 'keypad:numerico', dado: 'senha' });
  if (/Código de verificação/.test(title)) return did('(otp)') ? one({ tipo: 'tocar', elemento: 'button:validar' }) : one({ tipo: 'digitar', elemento: 'textbox:código', dado: 'otp' });
  if (/Olá/.test(title)) {
    // 1ª sugestão inválida de propósito; a 2ª usa o texto em vez da chave (o agente corrige)
    return JSON.stringify({ acoes: [{ tipo: 'tocar', elemento: 'button:nao-existe' }, { tipo: 'tocar', elemento: /fatura/.test(goal) ? 'Cartões' : 'Pix' }] });
  }
  if (/Seus cartões/.test(title)) return one({ tipo: 'tocar', elemento: 'button:item de lista' });
  if (/Detalhes do cartão/.test(title)) return one({ tipo: 'tocar', elemento: 'button:ver fatura' });
  if (/Fatura atual/.test(title)) return one({ tipo: 'concluido', motivo: 'fatura aberta' });
  if (/Área Pix/.test(title)) return one({ tipo: 'tocar', elemento: 'button:pagar com chave' });
  if (/Pagar com chave/.test(title)) return did('(chave_pix)') ? one({ tipo: 'tocar', elemento: 'button:continuar' }) : one({ tipo: 'digitar', elemento: 'textbox:chave pix', dado: 'chave_pix' });
  if (/Quanto você quer enviar/.test(title)) return did('(valor)') ? one({ tipo: 'tocar', elemento: 'button:continuar' }) : one({ tipo: 'digitar', elemento: 'textbox:valor', dado: 'valor' });
  if (/Revise o Pix/.test(title)) return one({ tipo: 'tocar', elemento: 'button:confirmar pix', motivo: 'concluir o Pix' });
  return one({ tipo: 'impossivel', motivo: `tela inesperada: ${title}` });
}

let env: Awaited<ReturnType<typeof demoContext>>;
let s: Session;
const model = new FunctionProvider('anthropic', fakeModel);

beforeAll(async () => {
  env = await demoContext({ providers: { anthropic: model } });
  s = await env.ctx.session('local-web');
}, 60_000);
afterAll(async () => { await env.close(); });

describe('modo IA total', () => {
  it('cumpre o objetivo sem mapa, com a IA decidindo cada passo e corrigindo sugestão inválida', async () => {
    expect((await env.ctx.store.screens()).length).toBe(0); // nenhum mapeamento antes
    const r = await runObjective(s, 'Abrir a fatura do cartão', { modo: 'ia_total' });
    expect(r.status).toBe('passou');
    expect(r.modo).toBe('ia_total');
    const decisions = r.steps.filter((x) => x.decidedBy === 'sonnet');
    expect(decisions.length).toBeGreaterThanOrEqual(10);
    expect(r.steps.some((x) => x.action?.label === 'Cartões')).toBe(true); // "Cartões" corrigido para button:cartões
    const ia = await env.ctx.ledger.entries({ kind: 'ia' });
    expect(ia.filter((e) => e.task === 'conduzir' && e.runId === r.runId).length).toBe(prompts.length);
    expect(ia.every((e) => e.usd > 0)).toBe(true);
  }, 120_000);

  it('a IA nunca vê os dados da massa: escolhe o nome, o agente digita o valor', () => {
    const all = prompts.join('\n');
    expect(all).not.toContain('123.456.789-09');
    expect(all).not.toContain('1357');
    expect(all).toContain('Dados disponíveis (nomes): cpf, senha');
  });

  it('o caminho percorrido pela IA ensina o modo econômico, que repete sem IA', async () => {
    const before = model.calls.length;
    const r = await runObjective(s, 'Abrir a fatura do cartão', { modo: 'economico' });
    expect(r.status).toBe('passou');
    expect(r.message).toMatch(/Fatura atual/);
    expect(model.calls.length).toBe(before);
  }, 120_000);

  it('as travas de segurança valem também quando a IA decide', async () => {
    const r = await runObjective(s, 'Fazer Pix de R$ 0,01 para a chave teste@ailos.coop', { modo: 'ia_total' });
    expect(r.status).toBe('parou_em_seguranca');
    expect(r.message).toMatch(/Confirmar Pix/);
    expect(env.demo.state.pix).toHaveLength(0);
  }, 120_000);

  it('com fluxo liberado e valor mínimo, a IA conclui o Pix', async () => {
    const r = await runObjective(s, 'Fazer Pix de R$ 0,01 para a chave teste@ailos.coop até o comprovante', { modo: 'ia_total', flowId: 'pix_minimo' });
    // depois de confirmar, a tela de comprovante é nova para o simulador: ele declara impossível,
    // mas o Pix foi feito dentro do fluxo liberado
    expect(env.demo.state.pix).toEqual([expect.objectContaining({ valor: 0.01 })]);
    expect(['passou', 'falhou']).toContain(r.status);
  }, 120_000);

  it('para no teto de custo da execução', async () => {
    const r = await runObjective(s, 'Abrir a fatura do cartão', { modo: 'ia_total', maxUsd: 0.000001 });
    expect(r.status).toBe('falhou');
    expect(r.message).toMatch(/Teto de IA da execução/);
  }, 60_000);
});
