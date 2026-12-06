import { describe, expect, it } from 'vitest';
import { MemoryDb } from '../../src/core/db.js';
import { applySettings, SettingsStore, tokenMatches } from '../../src/core/settings.js';
import { loadConfig } from '../../src/core/config.js';
import { AgentContext } from '../../src/agent/factory.js';
import { validateSection } from '../../src/server/validate-settings.js';

const base = () => loadConfig('/nao-existe.yaml', { banco: 'memory' });

describe('configurações gerenciadas no banco', () => {
  it('cifra segredos no banco e só mostra os 4 últimos', async () => {
    const db = new MemoryDb();
    const st = new SettingsStore(db, 'chave');
    await st.saveSection('integracoes', { browserstack: { user: 'qe_ailos', key: 'AbCdEfGh12345678' } }, 'Lohn');
    await st.saveSection('massa', { cpf: '123.456.789-09', senha: '1357' }, 'Lohn');
    const raw = JSON.stringify(await db.list('settings'));
    expect(raw).not.toContain('AbCdEfGh12345678');
    expect(raw).not.toContain('123.456.789-09');
    expect(raw).toContain('qe_ailos'); // usuário não é segredo
    const m = await st.masked();
    expect(m.dados.integracoes!.browserstack!.key).toBe('••••5678');
    expect(m.dados.massa!.senha).toBe('••••');
    expect((await st.load()).integracoes!.browserstack!.key).toBe('AbCdEfGh12345678');
    expect(JSON.stringify(await st.history())).not.toContain('AbCdEfGh12345678');
  });

  it('valor mascarado mantém o segredo; valor novo troca', async () => {
    const st = new SettingsStore(new MemoryDb(), 'chave');
    await st.saveSection('integracoes', { browserstack: { user: 'u', key: 'segredo-antigo-1' } }, 'a');
    await st.saveSection('integracoes', { browserstack: { user: 'u2', key: '•••• go-1' } }, 'a');
    expect((await st.load()).integracoes!.browserstack).toEqual({ user: 'u2', key: 'segredo-antigo-1' });
    await st.saveSection('integracoes', { browserstack: { user: 'u2', key: 'segredo-novo-22' } }, 'a');
    expect((await st.load()).integracoes!.browserstack!.key).toBe('segredo-novo-22');
  });

  it('tokens de usuário viram hash e continuam valendo depois de reordenar', async () => {
    const st = new SettingsStore(new MemoryDb(), 'chave');
    await st.saveSection('usuarios', [{ nome: 'Lohn', perfil: 'admin', token: 'tok-1' }, { nome: 'Ana', perfil: 'qa', token: 'tok-2' }], 'a');
    const masked = (await st.masked()).dados.usuarios!;
    await st.saveSection('usuarios', [masked[1], masked[0]], 'a');
    const users = (await st.load()).usuarios!;
    expect(users[0].nome).toBe('Ana');
    expect(tokenMatches(users[0].token, 'tok-2')).toBe(true);
    expect(tokenMatches(users[1].token, 'tok-1')).toBe(true);
    expect(users[1].token).toMatch(/^sha256:/);
  });

  it('sem chave de criptografia, recusa segredo novo', async () => {
    const old = process.env.AGENTE_CHAVE; delete process.env.AGENTE_CHAVE;
    const st = new SettingsStore(new MemoryDb());
    await expect(st.saveSection('integracoes', { browserstack: { user: 'u', key: 'k12345678' } }, 'a')).rejects.toThrow(/AGENTE_CHAVE/);
    if (old === undefined) delete process.env.AGENTE_CHAVE; else process.env.AGENTE_CHAVE = old;
  });

  it('alvos do BrowserStack herdam as credenciais da integração', () => {
    const cfg = applySettings(base(), {
      integracoes: { browserstack: { user: 'u', key: 'k' } },
      alvos: { 'bs-android': { tipo: 'appium', appium: { platform: 'android', appId: 'br.coop.ailos.hml', browserstack: { device: 'Galaxy S23' } as never } } },
    });
    expect(cfg.alvos['bs-android'].appium!.browserstack).toMatchObject({ user: 'u', key: 'k', device: 'Galaxy S23' });
  });

  it('o painel manda: primeira subida leva o YAML para o banco; mudança recarrega o agente', async () => {
    const db = new MemoryDb();
    const cfg = loadConfig('/nao-existe.yaml', { banco: 'memory', chaveCriptografia: 'c', massa: { cpf: '1' }, alvos: { 'local-web': { tipo: 'playwright', playwright: { url: 'http://localhost:1/' } } } });
    const ctx = await new AgentContext(cfg, { db }).init();
    expect(Object.keys(ctx.config.alvos)).toEqual(['local-web']);
    await ctx.settings.saveSection('alvos', { 'bs-web': { tipo: 'playwright', playwright: { url: 'https://hml/', browserstack: {} } } }, 'Lohn');
    await ctx.settings.saveSection('integracoes', { browserstack: { user: 'u', key: 'k1234567' } }, 'Lohn');
    await ctx.reload();
    expect(Object.keys(ctx.config.alvos)).toEqual(['bs-web']);
    expect(ctx.config.alvos['bs-web'].playwright!.browserstack).toMatchObject({ user: 'u', key: 'k1234567' });
    // segunda subida com outro YAML não sobrescreve o banco
    const ctx2 = await new AgentContext({ ...cfg, alvos: { outro: cfg.alvos['local-web'] } }, { db }).init();
    expect(Object.keys(ctx2.config.alvos)).toEqual(['bs-web']);
  });

  it('valida as seções antes de gravar', () => {
    expect(validateSection('alvos', { 'Bs Android': { tipo: 'appium' } })).toMatch(/minúsculas/);
    expect(validateSection('alvos', { 'bs-android': { tipo: 'appium', appium: { platform: 'android' } } })).toMatch(/pacote/);
    expect(validateSection('seguranca', { fluxosLiberados: [{ id: 'x', maxAmountBrl: 50 }] })).toMatch(/R\$ 10,00/);
    expect(validateSection('seguranca', { fluxosLiberados: [], marcasProducao: [] })).toMatch(/marca de produção/);
    expect(validateSection('usuarios', [{ nome: 'Ana', perfil: 'qa' }])).toMatch(/administrador/);
    expect(validateSection('ia', { teto: { dailyUsd: 50, monthlyUsd: 10 } })).toMatch(/diário/);
    expect(validateSection('integracoes', { browserstack: { user: 'u' } })).toMatch(/chave/);
  });
});
