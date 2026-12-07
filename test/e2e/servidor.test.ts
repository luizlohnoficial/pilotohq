import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, request, type Server } from 'node:http';
import { chromium } from 'playwright-core';
import { Redis } from 'ioredis';
import { CHROME, demoContext } from './helpers.js';
import { createApi } from '../../src/server/http.js';
import { PgDb } from '../../src/core/db.js';
import { MapStore } from '../../src/map/store.js';
import { Ledger } from '../../src/costs/ledger.js';
import { RedisOtpProvider } from '../../src/otp/providers.js';

/** API do painel, fila, eventos, perfis, e o painel real no Chrome. Também PostgreSQL e OTP via Redis. */
let env: Awaited<ReturnType<typeof demoContext>>;
let server: Server;
let base: string;
let api: ReturnType<typeof createApi>;
let bsMock: Server;
const bsCalls: string[] = [];
const TOKENS = { leitor: 'tok-leitor', qa: 'tok-qa', admin: 'tok-admin' };
const call = (path: string, token: string, init: RequestInit = {}) =>
  fetch(base + path, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });

beforeAll(async () => {
  // Simulador da API REST do BrowserStack (o ambiente de teste não tem internet)
  bsMock = createServer((req, res) => {
    const ok = req.headers.authorization === `Basic ${Buffer.from('qe_ailos:chave-bs-123456').toString('base64')}`;
    bsCalls.push(`${req.method} ${req.url}`);
    res.setHeader('content-type', 'application/json');
    if (!ok) { res.statusCode = 401; res.end('{}'); return; }
    let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
      if (req.url!.endsWith('plan.json')) res.end(JSON.stringify({ automate_plan: req.url!.includes('app-automate') ? 'App Automate Pro' : 'Automate Pro', parallel_sessions_max_allowed: 2, parallel_sessions_running: 0, queued_sessions: 0 }));
      else if (req.url!.endsWith('devices.json')) res.end(JSON.stringify([{ os: 'android', os_version: '14.0', device: 'Samsung Galaxy S23' }, { os: 'ios', os_version: '18', device: 'iPhone 15' }]));
      else if (req.url!.endsWith('/upload')) res.end(JSON.stringify({ app_url: body.includes('app-hml.apk') ? 'bs://abc123' : 'bs://arquivo', custom_id: 'ailos-hml' }));
      else if (req.url!.endsWith('recent_apps')) res.end(JSON.stringify([{ app_name: 'app-hml.apk', app_url: 'bs://abc123', uploaded_at: '2026-12-05' }]));
      else { res.statusCode = 404; res.end('{}'); }
    });
  });
  await new Promise<void>((r) => bsMock.listen(0, '127.0.0.1', () => r()));
  process.env.AGENTE_BS_API = process.env.AGENTE_BS_AUTOMATE_API = `http://127.0.0.1:${(bsMock.address() as { port: number }).port}`;
  env = await demoContext({
    config: {
      painel: { porta: 0, usuarios: [
        { token: TOKENS.leitor, nome: 'Leitor', perfil: 'leitor' }, { token: TOKENS.qa, nome: 'Ana (QE)', perfil: 'qa' }, { token: TOKENS.admin, nome: 'Lohn', perfil: 'admin' },
      ] },
      custos: { devices: { 'local-web': { perMinute: 0.01 } }, orcamentoMensalUsd: 50, cambio: 5.55 },
    },
  });
  api = createApi(env.ctx);
  server = await api.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 60_000);
afterAll(async () => { server?.close(); bsMock?.close(); await env.close(); });

describe('API e perfis', () => {
  it('exige token e respeita o perfil', async () => {
    expect((await fetch(`${base}/api/saude`)).status).toBe(401);
    expect((await call('/api/saude', TOKENS.leitor)).status).toBe(200);
    const r = await call('/api/requests', TOKENS.leitor, { method: 'POST', body: JSON.stringify({ tipo: 'mapear', alvo: 'local-web' }) });
    expect(r.status).toBe(403);
    expect((await call('/api/config', TOKENS.qa, { method: 'PUT', body: '{}' })).status).toBe(403);
  });

  it('fila: mapear e testar em português pelo painel; eventos chegam por SSE', async () => {
    const events: string[] = [];
    const ctrl = new AbortController();
    const sse = fetch(`${base}/api/events?token=${TOKENS.leitor}`, { signal: ctrl.signal }).then(async (r) => {
      const reader = r.body!.getReader();
      const dec = new TextDecoder();
      for (;;) { const { value, done } = await reader.read(); if (done) break; events.push(dec.decode(value)); }
    }).catch(() => {});
    const m = await (await call('/api/requests', TOKENS.qa, { method: 'POST', body: JSON.stringify({ tipo: 'mapear', alvo: 'local-web' }) })).json();
    const t = await (await call('/api/requests', TOKENS.qa, { method: 'POST', body: JSON.stringify({ tipo: 'executar', alvo: 'local-web', objetivo: 'Abrir a fatura do cartão' }) })).json();
    expect(m.status).toBe('Na fila');
    await api.queue.drain(240_000);
    const list = await (await call('/api/requests', TOKENS.leitor)).json() as { id: string; status: string }[];
    expect(list.find((x) => x.id === m.id)!.status).toBe('Passou');
    expect(list.find((x) => x.id === t.id)!.status).toBe('Passou');
    ctrl.abort();
    await sse;
    const all = events.join('');
    expect(all).toContain('pedido.na_fila');
    expect(all).toContain('execucao.passo');
    expect(all).toContain('pedido.finalizado');
  }, 260_000);

  it('aceita o modo por pedido e recusa modo desconhecido', async () => {
    const bad = await call('/api/requests', TOKENS.qa, { method: 'POST', body: JSON.stringify({ tipo: 'executar', alvo: 'local-web', objetivo: 'x', modo: 'turbo' }) });
    expect(bad.status).toBe(400);
  });

  it('saúde mostra dependências e o acerto dos caches', async () => {
    const h = await (await call('/api/saude', TOKENS.leitor)).json();
    expect(h.banco).toMatch(/^ok/);
    expect(h.chaveDeCriptografia).toBe('definida');
    expect(h.caches.caminhos.cache).toBeGreaterThan(0);
    expect(h.caches.reconhecimento.hash).toBeGreaterThan(0);
    expect(h.ultimaManutencao).toBeTruthy(); // retenção roda ao subir
  });

  it('cancela pedido na fila e registra auditoria', async () => {
    const r1 = await (await call('/api/requests', TOKENS.qa, { method: 'POST', body: JSON.stringify({ tipo: 'executar', alvo: 'local-web', objetivo: 'Ver o extrato' }) })).json();
    const r2 = await (await call('/api/requests', TOKENS.qa, { method: 'POST', body: JSON.stringify({ tipo: 'executar', alvo: 'local-web', objetivo: 'Ver o extrato' }) })).json();
    const del = await call(`/api/requests/${r2.id}`, TOKENS.qa, { method: 'DELETE' });
    expect(del.status).toBe(200);
    await api.queue.drain(120_000);
    const audit = await (await call('/api/audit', TOKENS.admin)).json() as { acao: string; usuario: string }[];
    expect(audit.some((a) => a.acao === 'pedido.cancelado' && a.usuario === 'Ana (QE)')).toBe(true);
    void r1;
  }, 130_000);

  it('importa CSV pelo painel e exporta de volta', async () => {
    const exp = await (await call('/api/knowledge/export?plataforma=web', TOKENS.leitor)).text();
    expect(exp.split('\n').length).toBeGreaterThan(20);
    const dry = await (await call('/api/knowledge/dry-run', TOKENS.qa, { method: 'POST', body: exp, headers: { 'content-type': 'text/csv' } })).json();
    expect(dry.erros).toBe(0);
    const bad = await call('/api/knowledge/import', TOKENS.qa, { method: 'POST', body: 'a;b\n1;2', headers: { 'content-type': 'text/csv' } });
    expect(bad.status).toBe(400);
  });

  it('custos por jornada, por dia e CSV; configuração só cresce o bloqueio', async () => {
    const c = await (await call('/api/custos?dias=30', TOKENS.leitor)).json();
    expect(c.resumo.runs).toBeGreaterThanOrEqual(3);
    expect(c.porJornada.find((j: { journey: string }) => j.journey === 'Cartões').runs).toBeGreaterThanOrEqual(1);
    expect((await (await call('/api/custos.csv', TOKENS.leitor)).text()).split('\n')[0]).toContain('kind');
    const put = await call('/api/config', TOKENS.admin, { method: 'PUT', body: JSON.stringify({ tetoMensalUsd: 80, fluxosLiberados: [{ id: 'x', description: 'x', maxAmountBrl: 500 }] }) });
    expect(put.status).toBe(400);
    expect((await call('/api/config', TOKENS.admin, { method: 'PUT', body: JSON.stringify({ tetoMensalUsd: 80, acoesBloqueadas: 'resgatar tudo' }) })).status).toBe(200);
    const cfg = await (await call('/api/config', TOKENS.leitor)).json();
    expect(cfg.teto.monthlyUsd).toBe(80);
    expect(cfg.acoesBloqueadas).toMatch(/confirmar.*resgatar tudo/);
  });
});

describe('modo local e pedidos de outros sites', () => {
  /** Pedido cru, para controlar Host e Origin (o fetch não deixa trocar o Host). */
  const cru = (url: string, method: string, headers: Record<string, string>, body?: string) => new Promise<number>((ok, erro) => {
    const r = request(url, { method, headers }, (res) => { res.resume(); ok(res.statusCode!); });
    r.on('error', erro); r.end(body);
  });

  it('com usuários cadastrados, recusa pedido vindo de outro site mesmo com token', async () => {
    const auth = { authorization: `Bearer ${TOKENS.admin}` };
    expect(await cru(`${base}/api/saude`, 'GET', auth)).toBe(200);
    expect(await cru(`${base}/api/requests`, 'POST', { ...auth, 'content-type': 'text/plain', origin: 'https://site-malicioso.example' }, '{"tipo":"mapear","alvo":"local-web"}')).toBe(403);
    expect(await cru(`${base}/api/requests`, 'POST', { ...auth, 'content-type': 'text/plain', 'sec-fetch-site': 'cross-site' }, '{"tipo":"mapear","alvo":"local-web"}')).toBe(403);
    expect(await cru(`${base}/api/saude`, 'GET', { ...auth, origin: base })).toBe(200); // o próprio painel
  });

  it('token na URL só vale no stream de eventos', async () => {
    expect((await fetch(`${base}/api/saude?token=${TOKENS.admin}`)).status).toBe(401);
  });

  it('sem usuários, só entra quem abre por localhost, sem proxy e sem outro site', async () => {
    const local = await demoContext({ config: { painel: { porta: 0, usuarios: [] } } });
    const srv = await createApi(local.ctx).listen(0, '127.0.0.1');
    const porta = (srv.address() as { port: number }).port;
    const url = `http://127.0.0.1:${porta}/api/saude`;
    try {
      expect(await cru(url, 'GET', {})).toBe(200);
      expect(await cru(url, 'GET', { host: `localhost:${porta}` })).toBe(200);
      expect(await cru(url, 'GET', { host: `rebind.site-malicioso.example:${porta}` })).toBe(401); // DNS rebinding
      expect(await cru(url, 'GET', { 'x-forwarded-for': '10.0.0.7' })).toBe(401);            // atrás de proxy
      const pedido = '{"tipo":"mapear","alvo":"local-web"}';
      expect(await cru(url.replace('saude', 'requests'), 'POST', { 'content-type': 'text/plain', origin: 'https://site-malicioso.example' }, pedido)).toBe(403);
      expect((await local.ctx.db.list('requests')).length).toBe(0);
    } finally { srv.close(); await local.close(); }
  }, 60_000);
});

describe('configurações gerenciadas pelo painel', () => {
  it('configuração vem do banco, com segredos mascarados, e só admin vê', async () => {
    expect((await call('/api/configuracoes', TOKENS.qa)).status).toBe(403);
    const c = await (await call('/api/configuracoes', TOKENS.admin)).json();
    expect(c.versao).toBeGreaterThan(0); // o YAML de partida foi levado ao banco
    expect(c.dados.massa.senha).toBe('••••');
    expect(c.dados.usuarios[0].token).toMatch(/^••••/);
    expect(JSON.stringify(c)).not.toContain('1357');
  });

  it('BrowserStack: salva credenciais, testa o plano, envia o app e aponta o alvo', async () => {
    const bad = await call('/api/configuracoes/integracoes', TOKENS.admin, { method: 'PUT', body: JSON.stringify({ browserstack: { user: 'qe_ailos' } }) });
    expect(bad.status).toBe(400);
    expect((await call('/api/configuracoes/integracoes', TOKENS.admin, { method: 'PUT', body: JSON.stringify({ browserstack: { user: 'qe_ailos', key: 'chave-bs-123456' } }) })).status).toBe(200);
    const plan = await (await call('/api/integracoes/browserstack/testar', TOKENS.admin, { method: 'POST', body: '{}' })).json();
    expect(plan.appAutomate).toMatchObject({ plano: 'App Automate Pro', paralelosPermitidos: 2 });
    const wrong = await call('/api/integracoes/browserstack/testar', TOKENS.admin, { method: 'POST', body: JSON.stringify({ key: 'errada-000000' }) });
    expect(wrong.status).toBe(502);
    // novo alvo do BrowserStack sem credencial própria: herda da integração
    const alvos = (await (await call('/api/configuracoes', TOKENS.admin)).json()).dados.alvos;
    alvos['bs-android'] = { tipo: 'appium', appium: { platform: 'android', appId: 'br.coop.ailos.hml', browserstack: { device: 'Samsung Galaxy S23', osVersion: '14.0' } } };
    expect((await call('/api/configuracoes/alvos', TOKENS.admin, { method: 'PUT', body: JSON.stringify(alvos) })).status).toBe(200);
    const up = await (await call('/api/integracoes/browserstack/apps', TOKENS.admin, { method: 'POST', body: JSON.stringify({ url: 'https://artefatos.interno/app-hml.apk', alvo: 'bs-android' }) })).json();
    expect(up).toMatchObject({ appUrl: 'bs://abc123', alvo: 'bs-android' });
    const t = env.ctx.config.alvos['bs-android'].appium!;
    expect(t.app).toBe('bs://abc123');
    expect(t.browserstack).toMatchObject({ user: 'qe_ailos', key: 'chave-bs-123456', device: 'Samsung Galaxy S23' });
    // nada da chave sai pela API nem fica em claro no banco
    expect(JSON.stringify(await (await call('/api/configuracoes', TOKENS.admin)).json())).not.toContain('chave-bs-123456');
    expect(JSON.stringify(await env.ctx.db.list('settings'))).not.toContain('chave-bs-123456');
    const hist = await (await call('/api/configuracoes/historico', TOKENS.admin)).json();
    expect(hist[0].secao).toBe('alvos');
  });

  it('usuário novo ganha token gerado uma vez; o painel passa a aceitá-lo', async () => {
    const cur = (await (await call('/api/configuracoes', TOKENS.admin)).json()).dados.usuarios;
    const r = await (await call('/api/configuracoes/usuarios', TOKENS.admin, { method: 'PUT', body: JSON.stringify([...cur, { nome: 'Bruno (QE)', perfil: 'qa' }]) })).json();
    const tok = r.novosTokens[0].token;
    expect((await call('/api/eu', tok)).status).toBe(200);
    expect((await (await call('/api/eu', TOKENS.admin)).json()).perfil).toBe('admin'); // os outros continuam valendo
  });
});

describe('jornadas', () => {
  it('cadastra, edita (renomeando o histórico), importa, exporta, executa e exclui', async () => {
    const lista = async () => (await (await call('/api/jornadas', TOKENS.leitor)).json()) as { jornadas: { id: string; nome: string; stats: { telas: { total: number } } }[]; semJornada: number };
    const antes = await lista();
    expect(antes.jornadas.find((j) => j.nome === 'Cartões')!.stats.telas.total).toBeGreaterThan(0);
    expect((await call('/api/jornadas', TOKENS.leitor, { method: 'POST', body: '{}' })).status).toBe(403);
    // cria uma jornada com tela escolhida a dedo: a tela sai da jornada anterior
    const nova = await call('/api/jornadas', TOKENS.qa, { method: 'POST', body: JSON.stringify({ nome: 'Chaves Pix', telasFixas: ['web.minhas_chaves'], objetivos: ['Ver minhas chaves Pix'], criticidade: 'media' }) });
    expect(nova.status).toBe(201);
    expect((await env.ctx.store.get('web.minhas_chaves'))!.journey).toBe('Chaves Pix');
    expect((await call('/api/jornadas', TOKENS.qa, { method: 'POST', body: JSON.stringify({ nome: 'chaves pix', telas: 'x' }) })).status).toBe(409);
    // renomeia: o histórico de custos vai junto
    const before = (await env.ctx.ledger.byJourney()).find((j) => j.journey === 'Cartões')!.total;
    const ren = await (await call('/api/jornadas/cartoes', TOKENS.qa, { method: 'PUT', body: JSON.stringify({ nome: 'Cartões e faturas', telas: 'cart|fatura' }) })).json();
    expect(ren.historicoRenomeado).toBeGreaterThan(0);
    expect((await env.ctx.ledger.byJourney()).find((j) => j.journey === 'Cartões e faturas')!.total).toBeCloseTo(before, 8);
    // importa (simula e depois grava) e exporta
    const csv = 'nome;regra_telas;objetivos\nInvestimentos;invest|aplica;Abrir investimentos\nSeguros;seguro;';
    const sim = await (await call('/api/jornadas/importar?simular=1', TOKENS.qa, { method: 'POST', body: csv, headers: { 'content-type': 'text/plain' } })).json();
    expect(sim).toMatchObject({ simulado: true, novas: ['Seguros'], atualizadas: ['Investimentos'] });
    expect((await call('/api/jornadas/importar', TOKENS.qa, { method: 'POST', body: csv, headers: { 'content-type': 'text/plain' } })).status).toBe(200);
    expect((await lista()).jornadas.some((j) => j.nome === 'Seguros')).toBe(true);
    expect(await (await call('/api/jornadas/exportar', TOKENS.leitor)).text()).toMatch(/Chaves Pix;.*web\.minhas_chaves/);
    // executar: um pedido por objetivo
    const ex = await (await call('/api/jornadas/chaves_pix/executar', TOKENS.qa, { method: 'POST', body: JSON.stringify({ alvo: 'local-web' }) })).json();
    expect(ex.pedidos).toHaveLength(1);
    await api.queue.drain(120_000);
    // exclui
    expect((await call('/api/jornadas/seguros', TOKENS.qa, { method: 'DELETE' })).status).toBe(200);
    expect((await lista()).jornadas.some((j) => j.nome === 'Seguros')).toBe(false);
    const audit = await (await call('/api/audit', TOKENS.admin)).json() as { acao: string }[];
    for (const a of ['jornada.criada', 'jornada.editada', 'jornadas.importadas', 'jornada.executada', 'jornada.excluida']) expect(audit.some((x) => x.acao === a)).toBe(true);
  }, 150_000);

  it('jornada com processo assíncrono: fica em espera, adia, retoma ("passar") e conclui', async () => {
    const R = (id: string) => env.ctx.db.get<import('../../src/server/queue.js').AgentRequest>('requests', id);
    expect((await call('/api/jornadas', TOKENS.qa, { method: 'POST', body: JSON.stringify({ nome: 'Pix agendado', telas: 'chaves', objetivos: ['Ver minhas chaves Pix', 'Aguardar até 22:00', 'Ver o extrato'] }) })).status).toBe(201);
    const ex = await (await call('/api/jornadas/pix_agendado/executar', TOKENS.qa, { method: 'POST', body: JSON.stringify({ alvo: 'local-web' }) })).json();
    expect(ex.pedidos).toHaveLength(1); // encadeada: um pedido só
    const id = ex.pedidos[0];
    await api.queue.drain(120_000);
    let r = (await R(id))!;
    expect(r).toMatchObject({ tipo: 'jornada', status: 'Em espera', etapa: 1 });
    expect(r.retomarEm).toBeGreaterThan(Date.now());
    expect(r.historico![0]).toMatchObject({ etapa: 0, status: 'concluida' });
    // agendador não mexe antes da hora
    expect(await api.queue.tick()).toBe(0);
    // adiar para daqui a 90 min e depois "passar" (retomar agora)
    r = await (await call(`/api/requests/${id}/espera`, TOKENS.qa, { method: 'POST', body: JSON.stringify({ minutos: 90 }) })).json();
    expect(r.motivoEspera).toBe('Adiado manualmente');
    expect((await call(`/api/requests/${id}/espera`, TOKENS.leitor, { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await call(`/api/requests/${id}/retomar`, TOKENS.qa, { method: 'POST' })).status).toBe(200);
    await api.queue.drain(120_000);
    r = (await R(id))!;
    expect(r.status).toBe('Passou');
    expect(r.historico!.map((h) => h.status)).toEqual(['concluida', 'concluida', 'concluida']);
    expect((await call(`/api/requests/${id}/retomar`, TOKENS.qa, { method: 'POST' })).status).toBe(409);

    // espera por condição: verificação falha → espera e tenta de novo; prazo esgotado → falha
    expect((await call('/api/jornadas', TOKENS.qa, { method: 'POST', body: JSON.stringify({ nome: 'Lote noturno', telas: 'extrato', objetivos: ['Aguardar processamento: Ver o extrato e verificar que aparece Saldo bloqueado (a cada 15 min, até 1 h)'] }) })).status).toBe(201);
    const id2 = (await (await call('/api/jornadas/lote_noturno/executar', TOKENS.qa, { method: 'POST', body: JSON.stringify({ alvo: 'local-web' }) })).json()).pedidos[0];
    await api.queue.drain(120_000);
    r = (await R(id2))!;
    expect(r.status).toBe('Em espera');
    expect(r.historico!.at(-1)!.status).toBe('tentativa');
    // o agendador devolve à fila quando chega a hora (simulada); força o prazo vencido
    await env.ctx.db.put('requests', id2, { ...r, prazoCondicao: Date.now() + 1000 });
    expect(await api.queue.tick(Date.now() + 16 * 60_000)).toBe(1);
    await api.queue.drain(120_000);
    r = (await R(id2))!;
    expect(r.status).toBe('Falhou');
    expect(r.mensagem).toMatch(/não concluiu no prazo/);
    // espera manual de pedido na fila e cancelamento de quem está em espera
    const id3 = (await (await call('/api/jornadas/pix_agendado/executar', TOKENS.qa, { method: 'POST', body: JSON.stringify({ alvo: 'local-web' }) })).json()).pedidos[0];
    await api.queue.hold(id3).catch(() => {}); // pode já estar rodando: aí vira "pausar após a etapa"
    await api.queue.drain(120_000);
    r = (await R(id3))!;
    expect(r.status).toBe('Em espera');
    expect((await call(`/api/requests/${id3}`, TOKENS.qa, { method: 'DELETE' })).status).toBe(200);
    expect((await R(id3))!.status).toBe('Cancelado');
    const audit = await (await call('/api/audit', TOKENS.admin)).json() as { acao: string }[];
    for (const a of ['pedido.em_espera', 'pedido.retomado']) expect(audit.some((x) => x.acao === a)).toBe(true);
  }, 240_000);
});

describe('código do app (E17)', () => {
  it('admin configura o repositório, QA pede a leitura, a fila roda sem IA e o painel mostra', async () => {
    const fixture = new URL('../fixtures/flutter-app', import.meta.url).pathname;
    expect((await call('/api/codigo/analisar', TOKENS.qa, { method: 'POST', body: '{}' })).status).toBe(400);
    expect((await call('/api/configuracoes/codigo', TOKENS.admin, { method: 'PUT', body: JSON.stringify({ tipo: 'git', url: 'https://u:t@dev.azure.com/o/p/_git/app' }) })).status).toBe(400);
    expect((await call('/api/configuracoes/codigo', TOKENS.admin, { method: 'PUT', body: JSON.stringify({ tipo: 'local', caminho: fixture }) })).status).toBe(200);
    expect((await call('/api/codigo/analisar', TOKENS.leitor, { method: 'POST', body: '{}' })).status).toBe(403);
    const ia = env.ai.calls.length;
    const r = await call('/api/codigo/analisar', TOKENS.qa, { method: 'POST', body: JSON.stringify({ plataformas: ['web'] }) });
    expect(r.status).toBe(201);
    await api.queue.drain(60_000);
    expect(env.ai.calls.length).toBe(ia);
    const rel = await (await call('/api/codigo', TOKENS.leitor)).json() as { iaUsada: boolean; telas: unknown[]; conciliacao: { cobertura: { confirmadas: number } }[]; segredos: { trecho: string }[] };
    expect(rel.iaUsada).toBe(false);
    expect(rel.telas).toHaveLength(21);
    expect(rel.conciliacao[0].cobertura.confirmadas).toBeGreaterThanOrEqual(10);
    expect(JSON.stringify(rel)).not.toContain('AIzaSy');
    const audit = await (await call('/api/audit', TOKENS.admin)).json() as { acao: string }[];
    expect(audit.map((a) => a.acao)).toContain('codigo.leitura_pedida');
  }, 90_000);
});

describe('painel real no navegador', () => {
  it('abre sem erros de JavaScript e mostra dados do agente', async () => {
    const browser = await chromium.launch({ executablePath: CHROME });
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // fontes externas ficam bloqueadas no ambiente de teste sem internet: não contam como erro do painel
    page.on('console', (m) => { if (m.type() === 'error' && !/net::ERR_/.test(m.text())) errors.push(m.text()); });
    await page.goto(`${base}/?token=${TOKENS.admin}`);
    await page.waitForFunction(() => document.querySelector('#kpis')?.textContent?.includes('Execuções'));
    await page.waitForTimeout(500);
    const runsText = await page.locator('#ov-runs').innerText();
    expect(runsText).toMatch(/Abrir a fatura do cartão|Ver o extrato/);
    // usabilidade: busca (Ctrl+K) leva à execução; cabeçalho ordena; indicador leva à lista filtrada
    await page.keyboard.press('Control+k');
    await page.keyboard.type('extrato');
    expect(await page.locator('#ux-lista .ux-item').first().innerText()).toMatch(/extrato/i);
    await page.keyboard.press('Escape');
    await page.locator('#kpis .card.kpi').nth(1).click();
    await page.waitForTimeout(200);
    expect(page.url()).toContain('#execucoes');
    expect(await page.locator('#fx-status').inputValue()).toBe('Falhou');
    await page.locator('#v-execucoes th', { hasText: 'Duração' }).click();
    expect(await page.locator('#v-execucoes th', { hasText: 'Duração' }).getAttribute('aria-sort')).toBe('descending');
    expect(await page.locator('#v-execucoes .ux-filtro-info').innerText()).toMatch(/de \d+ execuções/);
    await page.goto(`${base}/?token=${TOKENS.admin}#mapa`);
    await page.selectOption('#map-plat', 'web');
    await page.waitForTimeout(300);
    expect(await page.locator('#flow .stn').count()).toBeGreaterThanOrEqual(15);
    expect(await page.locator('#flow').innerHTML()).toContain('Área Pix');
    await page.goto(`${base}/?token=${TOKENS.admin}#custos`);
    await page.waitForTimeout(500);
    expect(await page.locator('#by-jor').innerText()).toMatch(/Cartões/);
    await page.screenshot({ path: '.agente/painel-real.png', fullPage: false });
    await page.goto(`${base}/?token=${TOKENS.admin}#solicitar`);
    await page.waitForSelector('#modo');
    await page.selectOption('#modo', 'ia_total');
    expect(await page.locator('#estimate').innerText()).toMatch(/IA total: um modelo forte decide cada passo/);
    // Jornadas: lista e cadastro pela tela
    await page.goto(`${base}/?token=${TOKENS.admin}#jornadas`);
    await page.waitForSelector('#j-tabela tbody tr');
    expect(await page.locator('#j-tabela').innerText()).toMatch(/Chaves Pix/);
    await page.getByRole('button', { name: 'Nova jornada' }).click();
    await page.fill('#j-form input[placeholder="Pix e pagamentos"]', 'Extrato detalhado');
    await page.fill('#j-form input[placeholder="pix|pagar|boleto|comprovante"]', 'extrato');
    expect(await page.locator('#j-form').innerText()).toMatch(/A regra pega 1 tela\b/);
    await page.locator('#j-form').getByRole('button', { name: 'Salvar' }).click();
    await page.waitForFunction(() => document.querySelector('#j-tabela')?.textContent?.includes('Extrato detalhado'));
    // Configurações gerenciadas: BrowserStack, alvos, testar conexão pela tela
    await page.goto(`${base}/?token=${TOKENS.admin}#config`);
    await page.waitForSelector('#cfg-bs input');
    expect(await page.locator('#cfg-bs input').first().inputValue()).toBe('qe_ailos');
    expect(await page.locator('#cfg-alvos').innerText()).toMatch(/bs-android[\s\S]*BrowserStack App Automate[\s\S]*bs:\/\/abc123/);
    await page.getByRole('button', { name: 'Testar conexão' }).click();
    await page.waitForFunction(() => document.querySelector('#cfg-bs')?.textContent?.includes('Conectado'));
    await page.screenshot({ path: '.agente/painel-config.png', fullPage: true });
    // E17: conhecimento mostra o que veio do código; mapa marca telas que só existem no código
    await page.goto(`${base}/?token=${TOKENS.admin}#conhecimento`);
    await page.waitForFunction(() => document.querySelector('#codigo-app')?.textContent?.includes('ainda não alcançou'));
    const cod = await page.locator('#codigo-app').innerText();
    expect(cod).toMatch(/Seguros/);
    expect(cod).toMatch(/Chave de API do Google[\s\S]*••••E123/);
    expect(cod).not.toContain('AIzaSy');
    await page.screenshot({ path: '.agente/painel-codigo.png', fullPage: true });
    await page.goto(`${base}/?token=${TOKENS.admin}#mapa`);
    await page.selectOption('#map-plat', 'web');
    await page.waitForTimeout(300);
    expect(await page.locator('#flow').innerHTML()).toContain('Seguros');
    expect(errors).toEqual([]);
    await browser.close();
  }, 60_000);
});

describe('infra', () => {
  it('PostgreSQL guarda o mapa e o ledger', async () => {
    const db = new PgDb(process.env.AGENTE_PG ?? 'postgres://agente:agente@127.0.0.1:5432/agente_teste');
    const store = new MapStore(db);
    for (const s of await env.ctx.store.screens()) await store.save(s);
    const fresh = new MapStore(db);
    expect((await fresh.screens('web')).length).toBe((await env.ctx.store.screens('web')).length);
    const l = new Ledger(db);
    await l.record({ kind: 'ia', usd: 0.0003, journey: 'Pix e pagamentos', task: 'planejar', tier: 'haiku' });
    expect((await l.byTask()).length).toBeGreaterThan(0);
    await db.close();
  });

  it('OTP pelo Redis só aceita código posterior ao pedido', async () => {
    const r = new Redis('redis://127.0.0.1:6379');
    const since = Date.now();
    await r.set('otp:11999991234', JSON.stringify({ code: '111111', ts: since - 60_000 }));
    const p = new RedisOtpProvider('redis://127.0.0.1:6379');
    const got = p.getOtp({ recipient: '11999991234', since, timeoutMs: 5000 });
    setTimeout(() => void r.set('otp:11999991234', JSON.stringify({ code: '654321', ts: Date.now() })), 600);
    expect(await got).toBe('654321');
    await p.close(); await r.quit();
  });
});
