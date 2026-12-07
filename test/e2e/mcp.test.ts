import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { demoContext } from './helpers.js';
import { createApi } from '../../src/server/http.js';
import { createMcpServer, painelApi } from '../../src/integrations/mcp.js';

/** AGT-914: um assistente pede testes pelo MCP, com o mesmo controle de acesso do painel. */
let env: Awaited<ReturnType<typeof demoContext>>;
let server: Server;
let base: string;
const TOKENS = { leitor: 'tok-leitor', qa: 'tok-qa' };

async function cliente(token?: string) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(painelApi(base, token)).connect(a);
  const c = new Client({ name: 'teste', version: '1.0.0' });
  await c.connect(b);
  return c;
}
const textoDe = (r: Awaited<ReturnType<Client['callTool']>>) => (r.content as { text: string }[]).map((x) => x.text).join('\n');

beforeAll(async () => {
  env = await demoContext({ config: { painel: { porta: 0, usuarios: [
    { token: TOKENS.leitor, nome: 'Leitor', perfil: 'leitor' }, { token: TOKENS.qa, nome: 'Ana (QE)', perfil: 'qa' },
  ] } } });
  server = await createApi(env.ctx).listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 60_000);
afterAll(async () => { server?.close(); await env.close(); });

describe('servidor MCP', () => {
  it('oferece as ferramentas de pedir e acompanhar testes', async () => {
    const c = await cliente(TOKENS.qa);
    const nomes = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(nomes).toEqual(['cancelar_pedido', 'listar_alvos', 'listar_execucoes', 'listar_falhas', 'pedir_exploracao', 'pedir_mapeamento', 'pedir_teste', 'ver_pedido']);
    const alvos = textoDe(await c.callTool({ name: 'listar_alvos', arguments: {} }));
    expect(alvos).toContain('local-web');
    expect(alvos).toContain('pix_minimo');
    await c.close();
  });

  async function aguardar(c: Client, pedido: string) {
    const id = /^(EX-\S+):/.exec(pedido)?.[1];
    expect(id, pedido).toBeTruthy();
    let r = '';
    for (const fim = Date.now() + 120_000; Date.now() < fim;) {
      r = textoDe(await c.callTool({ name: 'ver_pedido', arguments: { id } }));
      if (/: (Passou|Falhou|Interrompido|Cancelado|Erro)\n/.test(r)) break;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    return { id, r };
  }

  it('pede um mapeamento e acompanha até o fim', async () => {
    const c = await cliente(TOKENS.qa);
    const { id, r } = await aguardar(c, textoDe(await c.callTool({ name: 'pedir_mapeamento', arguments: { alvo: 'local-web' } })));
    expect(r).toContain(`${id}: Passou`);
    expect(r).toMatch(/execução [0-9a-f-]{36}/);   // o id da execução chega inteiro ao assistente
    await c.close();
  }, 150_000);

  it('pede um teste em português e acompanha até o resultado, sem dado pessoal na resposta', async () => {
    const c = await cliente(TOKENS.qa);
    const pedido = textoDe(await c.callTool({ name: 'pedir_teste', arguments: { objetivo: 'Fazer Pix de R$ 0,01 para a chave teste@ailos.coop', alvo: 'local-web' } }));
    const { id, r } = await aguardar(c, pedido);
    expect(r).toContain(`${id}: Passou`);
    expect(r).toContain('Revise o Pix');           // parou na confirmação, sem concluir
    expect(r).toMatch(/100% das decisões sem IA/);
    expect(r).not.toContain('teste@ailos.coop');    // o mascarador passa por tudo o que volta ao assistente
    expect(textoDe(await c.callTool({ name: 'listar_execucoes', arguments: { limite: 5 } }))).toContain('Passou');
    await c.close();
  }, 150_000);

  it('respeita o perfil: leitor consulta, mas não pede', async () => {
    const c = await cliente(TOKENS.leitor);
    expect((await c.callTool({ name: 'listar_alvos', arguments: {} })).isError).toBeFalsy();
    const r = await c.callTool({ name: 'pedir_mapeamento', arguments: { alvo: 'local-web' } });
    expect(r.isError).toBe(true);
    expect(textoDe(r)).toContain('403');
    await c.close();
  });

  it('recusa sem token válido', async () => {
    const c = await cliente('token-errado');
    const r = await c.callTool({ name: 'listar_alvos', arguments: {} });
    expect(r.isError).toBe(true);
    expect(textoDe(r)).toContain('401');
    await c.close();
  });

  it('roda pela CLI como "pilothq mcp", por stdio', async () => {
    const t = new StdioClientTransport({
      command: process.execPath, args: ['--import', 'tsx', 'src/cli.ts', 'mcp', '--url', base],
      env: { ...process.env, PILOTHQ_TOKEN: TOKENS.leitor } as Record<string, string>, stderr: 'ignore',
    });
    const c = new Client({ name: 'teste-stdio', version: '1.0.0' });
    await c.connect(t);
    expect(textoDe(await c.callTool({ name: 'listar_alvos', arguments: {} }))).toContain('local-web');
    await c.close();
  }, 60_000);
});
