import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import type { AgentContext } from '../agent/factory.js';
import type { UserToken } from '../core/config.js';
import type { Finding, Platform } from '../core/types.js';
import { Ledger } from '../costs/ledger.js';
import { exportCsv, importRows, loadMapping, toRows, validateRows } from '../knowledge/csv.js';
import { createBug } from '../integrations/azure.js';
import { safeLog } from '../ai/mask.js';
import { RequestQueue } from './queue.js';
import { SECTIONS, type Section, isMasked, tokenMatches } from '../core/settings.js';
import { appExpirando, listDevices, recentApps, testBrowserStack, uploadApp } from '../integrations/browserstack.js';
import { notifyTeams } from '../integrations/azure.js';
import { AnthropicProvider } from '../ai/gateway.js';
import { validateSection } from './validate-settings.js';
import { runMaintenance } from './maintenance.js';
import { parseFaults } from '../drivers/driver.js';
import { ESPERA_RE, parseEspera } from '../agent/espera.js';
import { lastReport } from '../code/index.js';
import { journeyId, journeysToCsv, mergeJourneys, normalizeJourney, parseJourneys, reassignScreens, renameJourneyHistory, validateJourneys } from '../core/journeys.js';
import type { JourneyRule } from '../core/config.js';
import { hitRate, metrics } from '../core/metrics.js';
import { panelData } from './panel-data.js';
import { adaptPanel } from './panel-adapter.js';

/**
 * API do painel com eventos em tempo real (AGT-901), perfis de acesso (AGT-902) e auditoria (AGT-912).
 * Em produção roda atrás do App Service com Entra ID; os perfis vêm do token ou dos papéis do Entra.
 */

type Role = UserToken['perfil'];
interface Ctx { req: IncomingMessage; res: ServerResponse; url: URL; user: { nome: string; perfil: Role }; params: Record<string, string> }
type Handler = (c: Ctx) => Promise<unknown> | unknown;

const RANK: Record<Role, number> = { leitor: 0, qa: 1, admin: 2 };

const isLoopback = (a?: string) => !!a && (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1');
const HOST_LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/**
 * Pedido feito por uma página de outro site (CSRF) ou por outro subdomínio. O painel não usa CORS:
 * nenhum pedido legítimo vem de outra origem. Clientes fora do navegador (MCP, CLI, pipeline) não mandam Origin.
 */
function origemCruzada(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site === 'cross-site' || site === 'same-site') return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try { return new URL(origin).host !== req.headers.host; } catch { return true; } // "null": iframe isolado, file://
}

/** Modo local: só quem abre o painel na própria máquina, por localhost, sem proxy no meio. */
function acessoLocal(req: IncomingMessage): boolean {
  return isLoopback(req.socket.remoteAddress) && HOST_LOCAL.test(req.headers.host ?? '')
    && !req.headers['x-forwarded-for'] && !req.headers['x-forwarded-host'] && !req.headers.forwarded;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function body(req: IncomingMessage, limit = 5_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Corpo grande demais')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function json<T>(req: IncomingMessage): Promise<T> {
  const t = await body(req);
  try { return (t ? JSON.parse(t) : {}) as T; } catch { throw new HttpError(400, 'JSON inválido'); }
}

export function createApi(ctx: AgentContext, opts: { panelHtmlPath?: string } = {}) {
  const queue = new RequestQueue(ctx);
  const routes: { method: string; re: RegExp; keys: string[]; role: Role; h: Handler }[] = [];
  const add = (method: string, path: string, role: Role, h: Handler) => {
    const keys: string[] = [];
    const re = new RegExp(`^${path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, role, h });
  };
  const audit = async (c: Ctx, acao: string, detalhe: unknown) => {
    const id = `${Date.now()}-${randomUUID().slice(0, 6)}`;
    await ctx.db.put('audit', id, { id, at: Date.now(), usuario: c.user.nome, perfil: c.user.perfil, acao, detalhe });
  };

  function authenticate(req: IncomingMessage, url: URL): { nome: string; perfil: Role } | null {
    // Token na URL só no stream de eventos (o EventSource não manda cabeçalho); na URL ele vaza em logs de proxy.
    const header = req.headers.authorization?.replace(/^Bearer\s+/i, '') ?? (url.pathname === '/api/events' ? url.searchParams.get('token') : null) ?? '';
    const users = ctx.config.painel.usuarios;
    if (header) {
      const u = users.find((x) => x.token && tokenMatches(x.token, header));
      if (u) return { nome: u.nome, perfil: u.perfil };
    }
    // App Service com Entra ID (Easy Auth): papéis vêm no cabeçalho assinado pela plataforma
    if (process.env.AGENTE_CONFIA_EASYAUTH === '1' && req.headers['x-ms-client-principal']) {
      try {
        const p = JSON.parse(Buffer.from(String(req.headers['x-ms-client-principal']), 'base64').toString('utf8')) as { claims: { typ: string; val: string }[] };
        const roles = p.claims.filter((c) => c.typ === 'roles').map((c) => c.val);
        const nome = String(req.headers['x-ms-client-principal-name'] ?? 'usuário');
        return { nome, perfil: roles.includes('Agente.Admin') ? 'admin' : roles.includes('Agente.QA') ? 'qa' : 'leitor' };
      } catch { return null; }
    }
    // Sem usuários cadastrados: só quem está na própria máquina entra (primeira configuração).
    // Exposto na rede ou atrás de proxy sem usuários, o painel recusa todo mundo. O Host precisa ser localhost
    // também contra DNS rebinding (um domínio externo que passa a apontar para 127.0.0.1).
    if (ctx.config.painel.usuarios.length === 0 && acessoLocal(req)) return { nome: 'local', perfil: 'admin' };
    return null;
  }

  // ---------- rotas ----------
  // AGT-1104: saúde do agente e das dependências
  add('GET', '/api/saude', 'leitor', async () => {
    const t0 = Date.now();
    let banco: string;
    try { await ctx.db.get('meta', 'ping'); banco = `ok (${Date.now() - t0} ms)`; } catch (e) { banco = `falhou: ${(e as Error).message}`; }
    const reqs = await queue.list();
    return {
      ok: banco.startsWith('ok'), banco, telas: (await ctx.store.screens()).length,
      ia: ctx.config.ia.desligada || !ctx.gateway ? 'desligada' : ctx.gateway.circuitOpen ? 'teto atingido' : 'ligada',
      modoPadrao: ctx.config.ia.modoPadrao ?? 'economico',
      browserstack: ctx.config.integracoes?.browserstack?.user ? 'configurado' : 'não configurado',
      alvos: Object.keys(ctx.config.alvos),
      fila: { naFila: reqs.filter((r) => r.status === 'Na fila').length, rodando: reqs.filter((r) => r.status === 'Rodando').length },
      ultimaManutencao: await ctx.db.get('meta', 'ultima_manutencao'),
      chaveDeCriptografia: ctx.settings.canStoreSecrets ? 'definida' : 'ausente',
      caches: {
        ia: { ...metrics.cacheIa, acerto: hitRate(metrics.cacheIa.memoria + metrics.cacheIa.banco, metrics.cacheIa.falta) },
        reconhecimento: { ...metrics.reconhecimento, semCalculo: hitRate(metrics.reconhecimento.hash ?? 0, Object.entries(metrics.reconhecimento).filter(([k]) => k !== 'hash' && k !== 'assinaturaConhecida').reduce((a, [, v]) => a + v, 0)) },
        caminhos: { ...metrics.caminho, acerto: hitRate(metrics.caminho.cache, metrics.caminho.calculado) },
        painel: { ...metrics.painel, acerto: hitRate(metrics.painel.cache, metrics.painel.montado) },
      },
    };
  });
  add('POST', '/api/manutencao', 'admin', () => runMaintenance(ctx));
  add('GET', '/api/eu', 'leitor', (c) => c.user);
  // Cache dos dados do painel: vários navegadores abertos e eventos em rajada não remontam tudo a cada pedido
  let painelCache: { at: number; data: unknown } | null = null;
  ctx.events.on('evento', (e: { tipo?: string }) => { if (e.tipo !== 'execucao.passo') painelCache = null; });
  add('GET', '/api/painel', 'leitor', async () => {
    if (painelCache && Date.now() - painelCache.at < 2000) { metrics.painel.cache++; return painelCache.data; }
    metrics.painel.montado++;
    const data = await panelData(ctx, await queue.list());
    painelCache = { at: Date.now(), data };
    return data;
  });

  add('GET', '/api/mapa', 'leitor', async (c) => {
    const p = (c.url.searchParams.get('plataforma') ?? undefined) as Platform | undefined;
    return { telas: await ctx.store.screens(p), transicoes: await ctx.store.transitions() };
  });
  add('GET', '/api/telas/:id', 'leitor', async (c) => (await ctx.store.get(decodeURIComponent(c.params.id))) ?? Promise.reject(new HttpError(404, 'Tela não encontrada')));
  add('GET', '/api/mapa/diff', 'leitor', async (c) => ctx.store.diff(c.url.searchParams.get('de') ?? '', c.url.searchParams.get('para') ?? ''));

  add('GET', '/api/execucoes', 'leitor', async (c) => {
    const limit = Number(c.url.searchParams.get('limite') ?? 50);
    return (await ctx.db.list<{ startedAt: number }>('runs')).sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
  });
  add('GET', '/api/execucoes/:id', 'leitor', async (c) => (await ctx.db.get('runs', c.params.id)) ?? Promise.reject(new HttpError(404, 'Execução não encontrada')));

  add('GET', '/api/requests', 'leitor', () => queue.list());
  add('POST', '/api/requests', 'qa', async (c) => {
    const b = await json<{ tipo: string; alvo: string; objetivo?: string; fluxo?: string; minutos?: number; prioridade?: number; modo?: 'economico' | 'ia_total'; tetoUsd?: number; falhas?: string }>(c.req);
    if (b.modo && !['economico', 'ia_total'].includes(b.modo)) throw new HttpError(400, 'modo deve ser economico ou ia_total');
    if (b.modo === 'ia_total' && (!ctx.gateway || ctx.config.ia.desligada)) throw new HttpError(400, 'Modo IA total precisa da IA ligada em Configurações › IA');
    if (!['executar', 'explorar', 'mapear', 'exportar', 'conferir_csv', 'caos'].includes(b.tipo)) throw new HttpError(400, 'tipo inválido');
    if (b.tipo === 'caos') { if (!b.objetivo?.trim()) throw new HttpError(400, 'Teste de caos precisa de um objetivo'); try { parseFaults(b.falhas ?? ''); } catch (e) { throw new HttpError(400, (e as Error).message); } if (!b.falhas?.trim()) throw new HttpError(400, 'Informe as falhas, ex.: /api/investimentos=erro500'); }
    if (b.tipo === 'executar' && !b.objetivo?.trim()) throw new HttpError(400, 'Descreva o objetivo do teste');
    if (b.fluxo && c.user.perfil !== 'admin' && !ctx.safety.flow(b.fluxo)) throw new HttpError(403, 'Fluxo não liberado');
    try {
      const r = await queue.submit({ tipo: b.tipo as 'executar', alvo: b.alvo, objetivo: b.objetivo, fluxo: b.fluxo, minutos: b.minutos, prioridade: b.prioridade, modo: b.modo, falhas: b.falhas, tetoUsd: b.tetoUsd && b.tetoUsd > 0 ? Math.min(Number(b.tetoUsd), 5) : undefined, autor: c.user.nome });
      await audit(c, 'pedido.criado', { id: r.id, tipo: r.tipo, alvo: r.alvo, objetivo: r.objetivo ? safeLog(r.objetivo) : undefined });
      c.res.statusCode = 201;
      return r;
    } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  add('DELETE', '/api/requests/:id', 'qa', async (c) => {
    try { const r = await queue.cancel(c.params.id); await audit(c, 'pedido.cancelado', { id: r.id }); return r; }
    catch (e) { throw new HttpError(409, (e as Error).message); }
  });

  // Espera: colocar em espera (até um horário ou manual) e "passar" (retomar agora)
  add('POST', '/api/requests/:id/espera', 'qa', async (c) => {
    const b = await json<{ ate?: string | number; minutos?: number; motivo?: string }>(c.req).catch(() => ({} as { ate?: string | number; minutos?: number; motivo?: string }));
    const ate = b.minutos ? Date.now() + Number(b.minutos) * 60_000 : b.ate !== undefined ? (typeof b.ate === 'number' ? b.ate : Date.parse(b.ate)) : undefined;
    try { const r = await queue.hold(c.params.id, { ate, motivo: b.motivo ? safeLog(b.motivo).slice(0, 200) : undefined }); await audit(c, 'pedido.em_espera', { id: r.id, ate: r.retomarEm }); return r; }
    catch (e) { throw new HttpError(409, (e as Error).message); }
  });
  add('POST', '/api/requests/:id/retomar', 'qa', async (c) => {
    try { const r = await queue.resume(c.params.id); await audit(c, 'pedido.retomado', { id: r.id }); return r; }
    catch (e) { throw new HttpError(409, (e as Error).message); }
  });

  // E17: mapeamento pelo código do app Flutter
  add('GET', '/api/codigo', 'leitor', async () => (await lastReport(ctx)) ?? null);
  add('POST', '/api/codigo/analisar', 'qa', async (c) => {
    const b = await json<{ plataformas?: string[] }>(c.req).catch(() => ({} as { plataformas?: string[] }));
    if (!ctx.config.codigo) throw new HttpError(400, 'Configure o repositório do app em Configurações › Código do app');
    const plataformas = (b.plataformas ?? []).filter((p) => ['android', 'ios', 'web'].includes(p)) as Platform[];
    const r = await queue.submit({ tipo: 'codigo', alvo: 'codigo', objetivo: 'Mapear telas pelo código do app', plataformas: plataformas.length ? plataformas : undefined, autor: c.user.nome });
    await audit(c, 'codigo.leitura_pedida', { id: r.id, origem: ctx.config.codigo.tipo === 'git' ? safeLog(ctx.config.codigo.url ?? '') : 'pasta local', branch: ctx.config.codigo.branch });
    c.res.statusCode = 201;
    return r;
  });

  add('GET', '/api/findings', 'leitor', () => ctx.db.list('findings'));
  add('GET', '/api/caos', 'leitor', async () => (await ctx.db.list<{ at: number }>('chaos')).sort((a, b) => b.at - a.at));
  add('POST', '/api/findings/:id/bug', 'qa', async (c) => {
    const f = await ctx.db.get<Finding & { status?: string; bug?: unknown }>('findings', c.params.id);
    if (!f) throw new HttpError(404, 'Falha não encontrada');
    let out: { id?: number; url?: string } = {};
    if (ctx.config.azureBoards?.pat) out = await createBug(f, ctx.config.azureBoards);
    f.status = 'bug';
    f.bug = out;
    await ctx.db.put('findings', f.id, f);
    await audit(c, 'falha.bug', { id: f.id, bug: out });
    return out;
  });
  add('POST', '/api/findings/:id/discard', 'qa', async (c) => {
    const f = await ctx.db.get<Finding & { status?: string; motivo?: string }>('findings', c.params.id);
    if (!f) throw new HttpError(404, 'Falha não encontrada');
    const b = await json<{ motivo?: string }>(c.req);
    f.status = 'descartada';
    f.motivo = b.motivo ?? '';
    await ctx.db.put('findings', f.id, f);
    await audit(c, 'falha.descartada', { id: f.id, motivo: f.motivo });
    return { ok: true };
  });

  add('POST', '/api/knowledge/dry-run', 'qa', async (c) => {
    const text = await body(c.req);
    const mapping = loadMapping(c.url.searchParams.get('mapeamento') ?? undefined);
    const { rows, unknown, missing } = toRows(text, mapping);
    const existing = new Set((await ctx.store.screens()).map((s) => s.id));
    return validateRows(rows, existing, unknown, missing);
  });
  add('POST', '/api/knowledge/import', 'qa', async (c) => {
    const text = await body(c.req);
    const { rows, unknown, missing } = toRows(text, loadMapping(c.url.searchParams.get('mapeamento') ?? undefined));
    const report = validateRows(rows, new Set((await ctx.store.screens()).map((s) => s.id)), unknown, missing);
    if (missing.length) throw new HttpError(400, `Colunas obrigatórias ausentes: ${missing.join(', ')}`);
    const res = await importRows(ctx.store, ctx.db, rows, report, c.user.nome);
    await audit(c, 'conhecimento.importado', res);
    return { validacao: { erros: report.erros, avisos: report.avisos, ok: report.ok }, importacao: res };
  });
  add('GET', '/api/knowledge/export', 'leitor', async (c) => {
    const p = (c.url.searchParams.get('plataforma') ?? undefined) as Platform | undefined;
    c.res.setHeader('content-type', 'text/csv; charset=utf-8');
    c.res.setHeader('content-disposition', 'attachment; filename="conhecimento-telas.csv"');
    return '﻿' + exportCsv(await ctx.store.screens(p));
  });

  add('GET', '/api/custos', 'leitor', async (c) => {
    const days = Number(c.url.searchParams.get('dias') ?? 30);
    const f = { from: Date.now() - days * 86_400_000, platform: (c.url.searchParams.get('plataforma') || undefined) as Platform | undefined, journey: c.url.searchParams.get('jornada') || undefined };
    return {
      resumo: await ctx.ledger.summary(days, f), porDia: await ctx.ledger.byDay(f), porJornada: await ctx.ledger.byJourney(f),
      porTarefa: await ctx.ledger.byTask(f), porMes: await ctx.ledger.byMonth({}, ctx.config.custos.orcamentoMensalUsd),
    };
  });
  add('GET', '/api/custos.csv', 'leitor', async (c) => {
    const days = Number(c.url.searchParams.get('dias') ?? 30);
    c.res.setHeader('content-type', 'text/csv; charset=utf-8');
    c.res.setHeader('content-disposition', `attachment; filename="custos-${days}-dias.csv"`);
    return '﻿' + Ledger.toCsv(await ctx.ledger.entries({
      from: Date.now() - days * 86_400_000, platform: (c.url.searchParams.get('plataforma') || undefined) as Platform | undefined, journey: c.url.searchParams.get('jornada') || undefined,
    }));
  });

  add('GET', '/api/config', 'leitor', () => ({
    teto: ctx.config.ia.teto, fluxosLiberados: ctx.safety.cfg.allowedFlows, acoesBloqueadas: ctx.safety.cfg.blockedLabels.source,
    acoesEvitadas: ctx.safety.cfg.avoidLabels.source, iaLigada: !!ctx.gateway && !ctx.config.ia.desligada,
  }));
  add('PUT', '/api/config', 'admin', async (c) => {
    const b = await json<{ tetoMensalUsd?: number; tetoDiarioUsd?: number; fluxosLiberados?: { id: string; description: string; maxAmountBrl: number }[]; acoesBloqueadas?: string }>(c.req);
    const managed = await ctx.settings.load();
    if (b.tetoMensalUsd !== undefined || b.tetoDiarioUsd !== undefined) {
      const ia = managed.ia ?? ctx.config.ia;
      await saveSection(c, 'ia', { ...ia, teto: { ...ia.teto, ...(b.tetoMensalUsd !== undefined ? { monthlyUsd: Number(b.tetoMensalUsd) } : {}), ...(b.tetoDiarioUsd !== undefined ? { dailyUsd: Number(b.tetoDiarioUsd) } : {}) } });
    }
    if (b.fluxosLiberados || b.acoesBloqueadas) {
      const seg = { ...(managed.seguranca ?? ctx.config.seguranca) };
      if (b.fluxosLiberados) seg.fluxosLiberados = b.fluxosLiberados;
      // só pode ampliar o bloqueio: o padrão continua valendo
      if (b.acoesBloqueadas) seg.acoesBloqueadasExtras = [seg.acoesBloqueadasExtras, b.acoesBloqueadas].filter(Boolean).join('|');
      await saveSection(c, 'seguranca', seg);
    }
    return { ok: true };
  });

  // ---------- configurações gerenciadas (banco, versionadas, segredos cifrados) ----------
  async function saveSection(c: Ctx, section: Section, value: unknown) {
    const err = validateSection(section, value);
    if (err) throw new HttpError(400, err);
    let doc;
    try { doc = await ctx.settings.saveSection(section, value, c.user.nome); }
    catch (e) { throw new HttpError(400, (e as Error).message); }
    await ctx.reload();
    await audit(c, 'config.alterada', { secao: section, versao: doc.versao });
    ctx.events.emit('evento', { tipo: 'config.alterada', secao: section, versao: doc.versao });
    return doc;
  }
  add('GET', '/api/configuracoes', 'admin', async () => ({ ...(await ctx.settings.masked()), podeGuardarSegredos: ctx.settings.canStoreSecrets, secoes: SECTIONS }));
  add('GET', '/api/configuracoes/historico', 'admin', () => ctx.settings.history());
  add('PUT', '/api/configuracoes/:secao', 'admin', async (c) => {
    const section = c.params.secao as Section;
    if (!SECTIONS.includes(section)) throw new HttpError(404, 'Seção desconhecida');
    let value = await json<unknown>(c.req);
    const novosTokens: { nome: string; token: string }[] = [];
    if (section === 'usuarios' && Array.isArray(value)) {
      value = (value as { nome: string; perfil: string; token?: string }[]).map((u) => {
        if (u.token) return u;
        const token = randomUUID().replace(/-/g, '');
        novosTokens.push({ nome: u.nome, token });
        return { ...u, token };
      });
    }
    const doc = await saveSection(c, section, value);
    return { ok: true, versao: doc.versao, ...(novosTokens.length ? { novosTokens } : {}) };
  });

  const bsCreds = (b: { user?: string; key?: string } = {}) => {
    const cur = ctx.config.integracoes?.browserstack;
    const user = b.user || cur?.user || '';
    const key = b.key && !isMasked(b.key) ? b.key : cur?.key ?? '';
    if (!user || !key) throw new HttpError(400, 'Configure usuário e chave do BrowserStack em Integrações');
    return { user, key };
  };
  add('POST', '/api/integracoes/browserstack/testar', 'admin', async (c) => {
    try { return await testBrowserStack(bsCreds(await json(c.req))); } catch (e) { throw e instanceof HttpError ? e : new HttpError(502, (e as Error).message); }
  });
  add('GET', '/api/integracoes/browserstack/devices', 'admin', async () => {
    try { return await listDevices(bsCreds()); } catch (e) { throw e instanceof HttpError ? e : new HttpError(502, (e as Error).message); }
  });
  add('GET', '/api/integracoes/browserstack/apps', 'qa', async () => {
    try { return (await recentApps(bsCreds())).map((a) => ({ ...a, ...(appExpirando(a.uploaded_at) ? { alerta: 'Enviado há mais de 25 dias: o BrowserStack apaga apps 30 dias após o último uso' } : {}) })); } catch (e) { throw e instanceof HttpError ? e : new HttpError(502, (e as Error).message); }
  });
  add('POST', '/api/integracoes/browserstack/apps', 'admin', async (c) => {
    // JSON {url, alvo?, customId?} ou o binário do APK/IPA com ?nome=app.apk&alvo=bs-android
    let src: { url?: string; file?: Buffer; fileName?: string; customId?: string };
    let alvo: string | undefined;
    if ((c.req.headers['content-type'] ?? '').includes('json')) {
      const b = await json<{ url: string; alvo?: string; customId?: string }>(c.req);
      src = { url: b.url, customId: b.customId };
      alvo = b.alvo;
    } else {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const ch of c.req) { size += (ch as Buffer).length; if (size > 800_000_000) throw new HttpError(413, 'App maior que 800 MB: envie pela URL do artefato'); chunks.push(ch as Buffer); }
      src = { file: Buffer.concat(chunks), fileName: c.url.searchParams.get('nome') ?? 'app.apk', customId: c.url.searchParams.get('customId') ?? undefined };
      alvo = c.url.searchParams.get('alvo') ?? undefined;
    }
    let up;
    try { up = await uploadApp(bsCreds(), src); } catch (e) { throw e instanceof HttpError ? e : new HttpError(502, (e as Error).message); }
    if (alvo) {
      const alvos = structuredClone((await ctx.settings.load()).alvos ?? ctx.config.alvos);
      const t = alvos[alvo];
      if (!t?.appium) throw new HttpError(400, `Alvo ${alvo} não é mobile`);
      t.appium.app = up.appUrl;
      // credenciais herdadas da integração não são copiadas para o alvo
      const integ = ctx.config.integracoes?.browserstack;
      for (const x of Object.values(alvos)) {
        const b = x.appium?.browserstack ?? x.playwright?.browserstack;
        if (b && integ && b.user === integ.user && b.key === integ.key) { b.user = ''; b.key = ''; }
      }
      await saveSection(c, 'alvos', alvos);
    }
    await audit(c, 'browserstack.app_enviado', { appUrl: up.appUrl, alvo });
    return { ...up, alvo };
  });
  add('POST', '/api/integracoes/teams/testar', 'admin', async () => {
    const ok = await notifyTeams(ctx.config.teams?.webhook, 'PilotHQ: teste de integração', 'Se você está lendo isto, o painel consegue avisar o time.');
    if (!ok) throw new HttpError(502, 'O Teams não aceitou a mensagem. Confira o webhook.');
    return { ok };
  });
  add('POST', '/api/integracoes/ia/testar', 'admin', async () => {
    const a = ctx.config.ia.anthropic;
    if (!a?.apiKey) throw new HttpError(400, 'Configure a chave da IA');
    try {
      const r = await new AnthropicProvider({ baseUrl: a.baseUrl, apiKey: a.apiKey, authHeader: a.authHeader, timeoutMs: 15_000 }).complete({ model: 'claude-haiku-5-5', system: 'Responda só: ok', prompt: 'ok?', maxTokens: 5 });
      return { ok: true, resposta: r.text, tokens: r.inputTokens + r.outputTokens };
    } catch (e) { throw new HttpError(502, (e as Error).message); }
  });

  // ---------- jornadas: cadastrar, editar, excluir, importar, exportar, executar ----------
  async function saveJourneys(c: Ctx, list: JourneyRule[], acao: string, detalhe: unknown) {
    const norm = list.map(normalizeJourney);
    const err = validateJourneys(norm);
    if (err) throw new HttpError(400, err);
    let doc;
    try { doc = await ctx.settings.saveSection('jornadas', norm, c.user.nome); } catch (e) { throw new HttpError(400, (e as Error).message); }
    await ctx.reload();
    const telas = await reassignScreens(ctx.store, ctx.config);
    await audit(c, acao, { ...(detalhe as object), versao: doc.versao, telasReatribuidas: telas });
    ctx.events.emit('evento', { tipo: 'jornadas.alteradas' });
    return { ok: true, versao: doc.versao, telasReatribuidas: telas };
  }
  const findJourney = (id: string) => {
    const j = ctx.config.jornadas.find((x) => journeyId(x) === decodeURIComponent(id));
    if (!j) throw new HttpError(404, 'Jornada não encontrada');
    return j;
  };
  add('GET', '/api/jornadas', 'leitor', async () => {
    const screens = await ctx.store.screens();
    const since = Date.now() - 30 * 86_400_000;
    const costs = await ctx.ledger.byJourney({ from: since });
    const runs = (await ctx.db.list<{ journey?: string; status: string; startedAt: number }>('runs')).sort((a, b) => b.startedAt - a.startedAt);
    return {
      jornadas: ctx.config.jornadas.map((j) => {
        const ts = screens.filter((s) => s.journey === j.nome);
        const c30 = costs.find((x) => x.journey === j.nome);
        const last = runs.find((r) => r.journey === j.nome);
        return { ...j, id: journeyId(j), stats: {
          telas: { total: ts.length, android: ts.filter((s) => s.platform === 'android').length, ios: ts.filter((s) => s.platform === 'ios').length, web: ts.filter((s) => s.platform === 'web').length },
          execucoes30: c30?.runs ?? 0, custoPorTeste: c30?.perTest ?? 0, ultimoStatus: last?.status, ultimaExecucao: last?.startedAt,
        } };
      }),
      telas: screens.map((s) => ({ id: s.id, nome: s.name, plataforma: s.platform, jornada: s.journey })),
      semJornada: screens.filter((s) => !s.journey).length,
    };
  });
  add('POST', '/api/jornadas', 'qa', async (c) => {
    const j = normalizeJourney(await json<Partial<JourneyRule>>(c.req));
    if (ctx.config.jornadas.some((x) => journeyId(x) === j.id || x.nome.toLowerCase() === j.nome.toLowerCase())) throw new HttpError(409, `Já existe a jornada "${j.nome}"`);
    c.res.statusCode = 201;
    return { ...(await saveJourneys(c, [...ctx.config.jornadas, j], 'jornada.criada', { nome: j.nome })), id: j.id };
  });
  add('PUT', '/api/jornadas/:id', 'qa', async (c) => {
    const cur = findJourney(c.params.id);
    const next = normalizeJourney({ ...(await json<Partial<JourneyRule>>(c.req)), id: journeyId(cur) });
    if (ctx.config.jornadas.some((x) => x !== cur && x.nome.toLowerCase() === next.nome.toLowerCase())) throw new HttpError(409, `Já existe a jornada "${next.nome}"`);
    const out = await saveJourneys(c, ctx.config.jornadas.map((x) => (x === cur ? next : x)), 'jornada.editada', { nome: next.nome, antes: cur.nome });
    let historico = 0;
    if (cur.nome !== next.nome) { historico = await renameJourneyHistory(ctx.db, cur.nome, next.nome); ctx.ledger.invalidate(); }
    return { ...out, historicoRenomeado: historico };
  });
  add('DELETE', '/api/jornadas/:id', 'qa', async (c) => {
    const cur = findJourney(c.params.id);
    return saveJourneys(c, ctx.config.jornadas.filter((x) => x !== cur), 'jornada.excluida', { nome: cur.nome });
  });
  add('POST', '/api/jornadas/importar', 'qa', async (c) => {
    const modo = c.url.searchParams.get('modo') === 'substituir' ? 'substituir' : 'mesclar';
    const simular = c.url.searchParams.get('simular') === '1';
    let parsed;
    try { parsed = parseJourneys(await body(c.req)); } catch (e) { throw new HttpError(400, `Arquivo não lido: ${(e as Error).message}`); }
    const m = mergeJourneys(ctx.config.jornadas, parsed.jornadas, modo);
    const erro = validateJourneys(m.jornadas);
    const resumo = { formato: parsed.formato, lidas: parsed.jornadas.length, novas: m.novas, atualizadas: m.atualizadas, removidas: m.removidas, erro };
    if (simular || erro) { if (erro && !simular) throw new HttpError(400, erro); return { ...resumo, simulado: true }; }
    return { ...resumo, ...(await saveJourneys(c, m.jornadas, 'jornadas.importadas', { modo, novas: m.novas.length, atualizadas: m.atualizadas.length, removidas: m.removidas.length })) };
  });
  add('GET', '/api/jornadas/exportar', 'leitor', (c) => {
    c.res.setHeader('content-type', 'text/csv; charset=utf-8');
    c.res.setHeader('content-disposition', 'attachment; filename="jornadas.csv"');
    return '\uFEFF' + journeysToCsv(ctx.config.jornadas);
  });
  add('POST', '/api/jornadas/:id/executar', 'qa', async (c) => {
    const j = findJourney(c.params.id);
    const b = await json<{ alvo: string; modo?: 'economico' | 'ia_total' }>(c.req);
    if (!j.objetivos?.length) throw new HttpError(400, `"${j.nome}" não tem objetivos de teste cadastrados`);
    const ids: string[] = [];
    try {
      // com espera (processo assíncrono) ou marcada como encadeada: um pedido só, etapas em ordem
      if (j.encadeada || j.objetivos.some((o) => ESPERA_RE.test(o))) {
        for (const o of j.objetivos) parseEspera(o); // erro claro antes de enfileirar
        ids.push((await queue.submit({ tipo: 'jornada', alvo: b.alvo, jornada: journeyId(j), objetivo: j.nome, etapas: j.objetivos, etapa: 0, modo: b.modo, autor: c.user.nome })).id);
      } else for (const objetivo of j.objetivos) ids.push((await queue.submit({ tipo: 'executar', alvo: b.alvo, objetivo, modo: b.modo, autor: c.user.nome })).id);
    } catch (e) { throw new HttpError(400, (e as Error).message); }
    await audit(c, 'jornada.executada', { nome: j.nome, alvo: b.alvo, pedidos: ids });
    return { pedidos: ids };
  });

  add('GET', '/api/audit', 'admin', async () => (await ctx.db.list<{ at: number }>('audit')).sort((a, b) => b.at - a.at).slice(0, 500));

  // ---------- servidor ----------
  const panelPath = opts.panelHtmlPath ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'painel', 'index.html');
  let panelCache: string | null = null;

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    res.setHeader('x-content-type-options', 'nosniff');
    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/painel')) {
        panelCache ??= adaptPanel(readFileSync(panelPath, 'utf8'), { build: ctx.config.build });
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        res.end(panelCache);
        return;
      }
      if (url.pathname === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
      if (origemCruzada(req)) throw new HttpError(403, 'Pedido de outra origem recusado: use o painel pelo próprio endereço dele.');
      const user = authenticate(req, url);
      if (url.pathname === '/api/events') {
        if (!user) throw new HttpError(401, 'Não autenticado');
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': conectado\n\n');
        const send = (ev: unknown) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
        const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
        ctx.events.on('evento', send);
        req.on('close', () => { clearInterval(ping); ctx.events.off('evento', send); });
        return;
      }
      const route = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!route) throw new HttpError(404, 'Rota não encontrada');
      if (!user) throw new HttpError(401, 'Não autenticado');
      if (RANK[user.perfil] < RANK[route.role]) throw new HttpError(403, `Perfil ${user.perfil} não pode fazer isso`);
      const m = url.pathname.match(route.re)!;
      const params = Object.fromEntries(route.keys.map((k, i) => [k, m[i + 1]]));
      const out = await route.h({ req, res, url, user, params });
      if (typeof out === 'string') { if (!res.getHeader('content-type')) res.setHeader('content-type', 'text/plain; charset=utf-8'); res.end(out); return; }
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(out));
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (!res.headersSent) { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); }
      res.end(JSON.stringify({ erro: status === 500 ? safeLog((e as Error).message) : (e as Error).message }));
    }
  }

  return {
    queue,
    listen(port = ctx.config.painel.porta, host = '0.0.0.0'): Promise<Server> {
      const server = createServer((req, res) => { void handle(req, res); });
      // retenção roda ao subir e a cada 6 horas
      void runMaintenance(ctx).catch(() => {});
      const timer = setInterval(() => void runMaintenance(ctx).catch(() => {}), 6 * 3_600_000);
      timer.unref();
      // jornadas em espera voltam à fila na hora certa (estado no banco: sobrevive a reinício)
      queue.startScheduler();
      server.on('close', () => { clearInterval(timer); queue.stopScheduler(); });
      return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
    },
  };
}
