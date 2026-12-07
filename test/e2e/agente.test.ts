import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { demoContext } from './helpers.js';
import { crawl } from '../../src/agent/crawler.js';
import { runObjective } from '../../src/agent/objective.js';
import { explore } from '../../src/agent/explorer.js';
import { playwrightSpec } from '../../src/codegen/specs.js';
import { exportCsv, importRows, toRows, validateRows } from '../../src/knowledge/csv.js';
import type { Session } from '../../src/agent/session.js';
import type { RunResult } from '../../src/core/types.js';
import { runChaos } from '../../src/agent/chaos.js';
import { parseFaults } from '../../src/drivers/driver.js';

/**
 * Ponta a ponta contra o app bancário de demonstração, no Chrome.
 * Prova o laço inteiro: mapear, testar em português, parar na confirmação, concluir fluxo liberado,
 * explorar caçando falhas, gerar spec que roda sem IA, CSV ida e volta e custos.
 */
let env: Awaited<ReturnType<typeof demoContext>>;
let s: Session;
let mapRun: RunResult;

beforeAll(async () => {
  env = await demoContext();
  s = await env.ctx.session('local-web');
  mapRun = await crawl(s, { maxSteps: 150 });
}, 180_000);
afterAll(async () => { await env.close(); });

describe('mapeamento', () => {
  it('mapeia as jornadas sem IA e sem passar das telas proibidas', async () => {
    expect(mapRun.status).toBe('passou');
    const screens = await env.ctx.store.screens('web');
    const names = screens.map((x) => x.name);
    expect(screens.length).toBeGreaterThanOrEqual(15);
    for (const n of ['Área Pix', 'Revise o Pix', 'Fatura atual', 'Investimentos', 'Seus cartões']) expect(names).toContain(n);
    expect(names).not.toContain('Comprovante'); // nunca confirma Pix no mapeamento
    expect(names).not.toContain('Abrir conta'); // ação evitada
    expect(names).not.toContain('Ativar biometria?'); // diálogo tratado por regra
    expect(screens.find((x) => x.name === 'Revise o Pix')!.tags).toContain('confirmacao_transacao');
    expect(env.ai.calls).toHaveLength(0); // todas as telas têm título: nome por regra
    expect(env.demo.state.pix).toHaveLength(0);
    const journeys = new Set(screens.map((x) => x.journey));
    expect(journeys).toEqual(new Set(['Acesso e conta', 'Pix e pagamentos', 'Cartões', 'Extrato', 'Investimentos']));
  });

  it('mapeamento incremental não revisita telas iguais', async () => {
    const before = (await env.ctx.store.transitions()).length;
    const r = await crawl(s, { incremental: true, maxSteps: 150 });
    expect(r.status).toBe('passou');
    const taps = r.steps.filter((x) => x.action?.kind === 'tap' && x.decidedBy !== 'grafo' && !x.note?.startsWith('bloqueado') && x.note !== 'transitório').length;
    expect(taps).toBeLessThan(mapRun.steps.filter((x) => x.action?.kind === 'tap').length / 2);
    expect((await env.ctx.store.transitions()).length).toBe(before);
  });
});

describe('testes em português', () => {
  it('vai até a confirmação do Pix pelo grafo, sem IA', async () => {
    const calls = env.ai.calls.length;
    const r = await runObjective(s, 'Fazer Pix de R$ 0,01 para a chave teste@ailos.coop');
    expect(r.status).toBe('passou');
    expect(r.message).toMatch(/Revise o Pix/);
    expect(env.ai.calls.length).toBe(calls);
    expect(r.steps.every((x) => ['grafo', 'regra'].includes(x.decidedBy))).toBe(true);
  });

  it('para na confirmação quando o fluxo não é liberado', async () => {
    const r = await runObjective(s, 'Fazer Pix de R$ 0,01 para a chave teste@ailos.coop até o comprovante');
    expect(r.status).toBe('parou_em_seguranca');
    expect(env.demo.state.pix).toHaveLength(0);
  });

  it('para quando o valor passa do máximo do fluxo liberado', async () => {
    const r = await runObjective(s, 'Fazer Pix de R$ 5,00 para a chave teste@ailos.coop até o comprovante', { flowId: 'pix_minimo' });
    expect(r.status).toBe('parou_em_seguranca');
    expect(r.message).toMatch(/acima do máximo/);
    expect(env.demo.state.pix).toHaveLength(0);
  });

  let pixRun: RunResult;
  it('conclui o fluxo liberado com valor mínimo e verifica o comprovante', async () => {
    pixRun = await runObjective(s, 'Fazer Pix de R$ 0,01 para a chave teste@ailos.coop até o comprovante e verificar que aparece Pix enviado com sucesso', { flowId: 'pix_minimo' });
    expect(pixRun.status).toBe('passou');
    expect(env.demo.state.pix).toEqual([expect.objectContaining({ valor: 0.01 })]);
    // nenhum dado da massa em claro nos passos gravados
    const text = JSON.stringify(pixRun.steps);
    expect(text).not.toContain('123.456.789-09');
    expect(text).not.toContain('1357');
  });

  it('verificação que falha deixa o teste falhado', async () => {
    const r = await runObjective(s, 'Ver o extrato e verificar que aparece Saldo bloqueado');
    expect(r.status).toBe('falhou');
    expect(r.message).toMatch(/não apareceu "Saldo bloqueado"/);
  });

  it('escolhe a tela mais funda quando o objetivo cita duas', async () => {
    const r = await runObjective(s, 'Abrir a fatura do cartão');
    expect(r.status).toBe('passou');
    expect(r.message).toMatch(/Fatura atual/);
  });

  it('gera spec Playwright que roda sem o agente e sem IA', async () => {
    mkdirSync('.agente', { recursive: true });
    const dir = mkdtempSync(join(process.cwd(), '.agente', 'spec-'));
    writeFileSync(join(dir, 'pix.spec.ts'), playwrightSpec({ title: 'Pix mínimo', run: pixRun, url: env.demo.url }));
    writeFileSync(join(dir, 'playwright.config.ts'), `export default { testDir: '.', timeout: 60000, use: { headless: true, launchOptions: { executablePath: '${process.env.CHROME_PATH ?? '/usr/bin/google-chrome'}' } } };`);
    // ambiente limpo: o spec roda como rodaria no pipeline, fora do processo do agente
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITEST|NODE_OPTIONS|TEST|TSX|BASE_URL|MODE|DEV|PROD|SSR)$/.test(k) && !k.startsWith('VITEST')));
    let out = '';
    try {
      // assíncrono: o app demo roda neste mesmo processo e precisa responder
      ({ stdout: out } = await promisify(execFile)('npx', ['playwright', 'test', '--config', join(dir, 'playwright.config.ts'), '--reporter=line'], {
        cwd: process.cwd(), encoding: 'utf8', env: { ...clean, CPF: '123.456.789-09', SENHA: '1357', OTP_URL: `${env.demo.url}otp`, CHAVE_PIX: 'teste@ailos.coop' }, timeout: 120_000,
      }));
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string };
      throw new Error(`spec falhou:\n${err.stdout}\n${err.stderr}`);
    }
    expect(out).toMatch(/1 passed/);
    expect(env.demo.state.pix).toHaveLength(2);
  }, 150_000);
});

describe('exploração caça-falhas', () => {
  it('encontra o erro da tela de investimentos e o 500 da API, sem duplicar', async () => {
    const r = await explore(s, { maxSteps: 60, seed: 7 });
    const kinds = (r.findings ?? []).map((f) => `${f.kind}@${f.screenId}`);
    expect(kinds).toContain('erro_generico@web.investimentos');
    expect(kinds).toContain('http@web.investimentos');
    expect(kinds).toContain('acessibilidade@web.investimentos');
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(env.demo.state.pix).toHaveLength(2); // exploração nunca confirma Pix
  });
});

describe('teste de caos e causa provável', () => {
  it('injeta falhas só nas requisições do teste, compara com a referência e aponta a causa', async () => {
    const rep = await runChaos(s, 'Ver o extrato', parseFaults('/api/sms=erro500, /api/sms=timeout, /api/investimentos=erro503'));
    expect(rep.referencia.status).toBe('passou');
    const [e500, tout, outra] = rep.casos;
    expect(e500.veredito).toBe('fragil'); // o app segue para o OTP mesmo com o SMS falhando e trava lá
    expect(e500.causaProvavel).toMatch(/POST \/api\/sms respondeu 500.*falha injetada/);
    expect(tout.veredito).toBe('fragil');
    expect(tout.causaProvavel).toMatch(/\/api\/sms ficou sem resposta/);
    expect(outra.veredito).toBe('resiliente'); // falha num serviço que a jornada não usa
    const f = (await env.ctx.db.list<{ kind: string; detail: string }>('findings')).filter((x) => x.kind === 'resiliencia');
    expect(f.length).toBe(2);
    // o backend de verdade não foi tocado: depois do caos, a mesma jornada passa
    expect((await runObjective(s, 'Ver o extrato')).status).toBe('passou');
  }, 180_000);
});

describe('conhecimento e custos', () => {
  it('exporta o mapa em CSV e reimporta sem alterações', async () => {
    const csv = exportCsv(await env.ctx.store.screens('web'));
    const { rows } = toRows(csv);
    const report = validateRows(rows);
    expect(report.erros).toBe(0);
    const r = await importRows(env.ctx.store, env.ctx.db, rows, report, 'teste');
    expect(r).toMatchObject({ telasCriadas: 0, elementosCriados: 0, elementosAtualizados: 0 });
  });

  it('registra custo de device por execução e por jornada', async () => {
    const byJ = await env.ctx.ledger.byJourney();
    const pix = byJ.find((j) => j.journey === 'Pix e pagamentos')!;
    expect(pix.runs).toBeGreaterThanOrEqual(4);
    expect(pix.device).toBeGreaterThan(0);
    const s30 = await env.ctx.ledger.summary(30);
    expect(s30.perTest).toBeGreaterThan(0);
  });
});

describe('login', () => {
  it('com a senha da massa errada, tenta uma vez só e para, sem bloquear o usuário de teste', async () => {
    const errado = await demoContext({ config: { massa: { cpf: '123.456.789-09', senha: '2468', telefone: '11999991234', chave_pix: 'teste@ailos.coop', valor_minimo: '0,01' } } });
    try {
      const r = await crawl(await errado.ctx.session('local-web'), { maxSteps: 80 });
      expect(r.status).toBe('erro');
      expect(r.message).toMatch(/senha da massa de teste foi recusada/);
      expect(r.steps.filter((x) => x.action?.kind === 'keypad')).toHaveLength(1);
    } finally { await errado.close(); }
  }, 120_000);
});
