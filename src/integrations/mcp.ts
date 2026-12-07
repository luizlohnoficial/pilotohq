import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { safeLog } from '../ai/mask.js';

/**
 * AGT-914: servidor MCP do PilotHQ, para pedir testes a partir de outros assistentes (Claude Code, por exemplo).
 *
 * Não abre o banco: fala com a API do painel, com o token do usuário. Assim vale o mesmo controle de acesso
 * (leitor só consulta; qa e admin pedem e cancelam), a mesma auditoria e as mesmas travas de segurança.
 * O texto livre que volta ao assistente (objetivos, mensagens, falhas) passa pelo mascarador. Os ids não:
 * um id de execução é um UUID, que o mascarador tomaria por chave Pix aleatória.
 */

export interface PainelApi {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body?: unknown): Promise<T>;
  del<T>(path: string): Promise<T>;
}

export function painelApi(baseUrl: string, token?: string, fetchImpl: typeof fetch = fetch): PainelApi {
  const base = baseUrl.replace(/\/+$/, '');
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let res: Response;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new Error(`Sem conexão com o painel do PilotHQ em ${base}: ${(e as Error).message}`);
    }
    const text = await res.text();
    let data: unknown = text;
    try { data = text ? JSON.parse(text) : null; } catch { /* resposta em texto */ }
    if (!res.ok) {
      const msg = (data && typeof data === 'object' && 'erro' in data ? String((data as { erro: unknown }).erro) : text) || `HTTP ${res.status}`;
      if (res.status === 401) throw new Error(`O painel recusou o token (401). Confira PILOTHQ_TOKEN. ${msg}`);
      if (res.status === 403) throw new Error(`Seu perfil não pode fazer isso (403). ${msg}`);
      throw new Error(msg);
    }
    return data as T;
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b ?? {}), del: (p) => call('DELETE', p) };
}

interface Pedido { id: string; tipo: string; alvo: string; objetivo?: string; status: string; criadoEm: number; inicio?: number; fim?: number; runId?: string; mensagem?: string; autor?: string }
interface Execucao { runId: string; kind: string; objective?: string; status: string; message?: string; platform?: string; startedAt: number; endedAt: number; steps: { decidedBy: string; screenName?: string }[]; findings?: { kind: string; detail: string; occurrences: number }[] }
interface Falha { id: string; kind: string; detail: string; occurrences: number; status?: string; causaProvavel?: string }

const FINAIS = ['Passou', 'Falhou', 'Interrompido', 'Cancelado', 'Erro'];
/** Os mesmos rótulos do painel. */
const STATUS_EXEC: Record<string, string> = { passou: 'Passou', falhou: 'Falhou', parou_em_seguranca: 'Parou em segurança', erro: 'Erro' };
const m = (s: string) => safeLog(s);
const texto = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });
const falhou = (e: unknown) => ({ ...texto(`Erro: ${m((e as Error).message)}`), isError: true });
const semIa = (r: Execucao) => (r.steps.length ? (r.steps.filter((s) => ['grafo', 'regra', 'nenhum'].includes(s.decidedBy)).length / r.steps.length) * 100 : 100);

function resumoPedido(p: Pedido): string {
  const linhas = [`${p.id}: ${p.status}`, `tipo ${p.tipo}, alvo ${p.alvo}${p.objetivo ? `, objetivo "${m(p.objetivo)}"` : ''}`];
  if (p.mensagem) linhas.push(m(p.mensagem));
  if (p.runId) linhas.push(`execução ${p.runId}`);
  if (!FINAIS.includes(p.status)) linhas.push('Ainda não terminou: consulte de novo com ver_pedido.');
  return linhas.join('\n');
}

function resumoExecucao(r: Execucao): string {
  const seg = ((r.endedAt - r.startedAt) / 1000).toFixed(1);
  const linhas = [
    `${r.runId}: ${STATUS_EXEC[r.status] ?? r.status}${r.objective ? ` (${m(r.objective)})` : ` (${r.kind})`}`,
    `${r.steps.length} passos em ${seg} s, ${semIa(r).toFixed(0)}% das decisões sem IA${r.platform ? `, ${r.platform}` : ''}`,
  ];
  if (r.message) linhas.push(m(r.message));
  const ultima = [...r.steps].reverse().find((s) => s.screenName)?.screenName;
  if (ultima) linhas.push(`última tela: ${m(ultima)}`);
  for (const f of r.findings ?? []) linhas.push(`falha ${f.kind}: ${m(f.detail)} (${f.occurrences}x)`);
  return linhas.join('\n');
}

export function createMcpServer(api: PainelApi): McpServer {
  const server = new McpServer({ name: 'pilothq', version: '0.1.0' }, {
    instructions: 'PilotHQ: o centro de comando do piloto automático de testes de app. Peça testes em português, '
      + 'mapeamentos e explorações num alvo de homologação, e acompanhe pelo id do pedido. Comece por listar_alvos. '
      + 'Os pedidos entram na fila do agente; use ver_pedido até o status ser final (Passou, Falhou, Interrompido, Cancelado ou Erro).',
  });
  const modo = z.enum(['economico', 'ia_total']).optional().describe('economico (padrão: mapa e regras, IA só no desvio) ou ia_total (a IA decide cada passo; custa mais)');

  server.registerTool('listar_alvos', {
    title: 'Listar alvos',
    description: 'Lista os alvos de execução configurados (por exemplo bs-android, local-web), se a IA está ligada e quantos pedidos há na fila.',
    inputSchema: {},
  }, async () => {
    try {
      const s = await api.get<{ alvos: string[]; ia: string; modoPadrao: string; telas: number; fila: { naFila: number; rodando: number } }>('/api/saude');
      const c = await api.get<{ fluxosLiberados: { id: string; description?: string; maxAmountBrl?: number }[] }>('/api/config');
      return texto([
        `Alvos: ${s.alvos.join(', ') || 'nenhum configurado'}`,
        `IA: ${s.ia}; modo padrão: ${s.modoPadrao}; ${s.telas} telas no mapa`,
        `Fila: ${s.fila.naFila} na fila, ${s.fila.rodando} rodando`,
        `Fluxos liberados para concluir operações: ${c.fluxosLiberados.map((f) => `${f.id}${f.maxAmountBrl ? ` (até R$ ${f.maxAmountBrl})` : ''}`).join(', ') || 'nenhum'}`,
      ].join('\n'));
    } catch (e) { return falhou(e); }
  });

  server.registerTool('pedir_teste', {
    title: 'Pedir um teste em português',
    description: 'Coloca na fila um teste descrito em português, como "entrar e abrir o extrato do último mês". '
      + 'Movimentação de dinheiro para na tela de confirmação, a não ser num fluxo liberado. Devolve o id do pedido.',
    inputSchema: {
      objetivo: z.string().min(3).describe('O que testar, em português'),
      alvo: z.string().describe('Alvo de execução, de listar_alvos'),
      modo,
      fluxo: z.string().optional().describe('Id de um fluxo liberado, para concluir a operação até o valor máximo dele'),
    },
  }, async ({ objetivo, alvo, modo: m, fluxo }) => {
    try { return texto(resumoPedido(await api.post<Pedido>('/api/requests', { tipo: 'executar', objetivo, alvo, modo: m, fluxo }))); } catch (e) { return falhou(e); }
  });

  server.registerTool('pedir_exploracao', {
    title: 'Pedir uma exploração caça-falhas',
    description: 'Coloca na fila uma exploração que percorre o app em busca de crashes, erros e telas quebradas.',
    inputSchema: { alvo: z.string(), minutos: z.number().int().min(1).max(120).optional().describe('Duração máxima'), modo },
  }, async ({ alvo, minutos, modo: m }) => {
    try { return texto(resumoPedido(await api.post<Pedido>('/api/requests', { tipo: 'explorar', alvo, minutos, modo: m }))); } catch (e) { return falhou(e); }
  });

  server.registerTool('pedir_mapeamento', {
    title: 'Pedir um mapeamento de telas',
    description: 'Coloca na fila um mapeamento: o crawler percorre o app e atualiza o mapa de telas.',
    inputSchema: { alvo: z.string() },
  }, async ({ alvo }) => {
    try { return texto(resumoPedido(await api.post<Pedido>('/api/requests', { tipo: 'mapear', alvo }))); } catch (e) { return falhou(e); }
  });

  server.registerTool('ver_pedido', {
    title: 'Ver um pedido',
    description: 'Mostra o status de um pedido e, quando terminou, o resultado da execução: passos, % sem IA, última tela e falhas.',
    inputSchema: { id: z.string().describe('Id do pedido, como EX-…') },
  }, async ({ id }) => {
    try {
      const p = (await api.get<Pedido[]>('/api/requests')).find((x) => x.id === id);
      if (!p) return falhou(new Error(`Pedido ${id} não encontrado`));
      let s = resumoPedido(p);
      if (p.runId) {
        const r = await api.get<Execucao>(`/api/execucoes/${encodeURIComponent(p.runId)}`).catch(() => undefined);
        if (r) s += `\n\n${resumoExecucao(r)}`;
      }
      return texto(s);
    } catch (e) { return falhou(e); }
  });

  server.registerTool('cancelar_pedido', {
    title: 'Cancelar um pedido',
    description: 'Cancela um pedido que ainda está na fila ou em espera.',
    inputSchema: { id: z.string() },
  }, async ({ id }) => {
    try { return texto(resumoPedido(await api.del<Pedido>(`/api/requests/${encodeURIComponent(id)}`))); } catch (e) { return falhou(e); }
  });

  server.registerTool('listar_execucoes', {
    title: 'Listar execuções recentes',
    description: 'As execuções mais recentes, com status, passos e % de decisões sem IA.',
    inputSchema: { limite: z.number().int().min(1).max(50).optional() },
  }, async ({ limite }) => {
    try {
      const rs = await api.get<Execucao[]>(`/api/execucoes?limite=${limite ?? 10}`);
      return texto(rs.length ? rs.map(resumoExecucao).join('\n\n') : 'Nenhuma execução ainda.');
    } catch (e) { return falhou(e); }
  });

  server.registerTool('listar_falhas', {
    title: 'Listar falhas',
    description: 'Falhas achadas pela exploração e pelos testes, já deduplicadas, com a causa provável quando há.',
    inputSchema: { situacao: z.enum(['novas', 'todas']).optional().describe('novas (padrão): só as que ainda não viraram bug nem foram descartadas') },
  }, async ({ situacao }) => {
    try {
      const fs = (await api.get<Falha[]>('/api/findings')).filter((f) => situacao === 'todas' || !f.status);
      if (!fs.length) return texto('Nenhuma falha.');
      return texto(fs.map((f) => `${f.id} ${f.kind}: ${m(f.detail)} (${f.occurrences}x)${f.status ? ` [${f.status}]` : ''}${f.causaProvavel ? `\n  ${m(f.causaProvavel)}` : ''}`).join('\n'));
    } catch (e) { return falhou(e); }
  });

  return server;
}

/** `pilothq mcp`: servidor MCP por stdio. Nada pode ir para o stdout além do protocolo. */
export async function runMcp(url: string, token?: string): Promise<void> {
  const server = createMcpServer(painelApi(url, token));
  await server.connect(new StdioServerTransport());
  console.error(`PilotHQ MCP ligado ao painel em ${url}${token ? '' : ' (sem token: só funciona com painel em modo local)'}`);
}
