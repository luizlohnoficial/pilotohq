import { describe, expect, it } from 'vitest';
import { MemoryDb } from '../../src/core/db.js';
import { MapStore } from '../../src/map/store.js';
import { exportCsv, importRows, loadMapping, parseCsv, reconcile, toRows, validateRows } from '../../src/knowledge/csv.js';
import { normalize } from '../../src/perception/normalize.js';
import { parseAriaSnapshot } from '../../src/perception/parse.js';
import { parseObjective, scoreScreens } from '../../src/agent/objective.js';
import { playwrightSpec, webdriverioSpec } from '../../src/codegen/specs.js';
import { buildCapabilities, wdioSelector } from '../../src/drivers/appium.js';
import type { RunResult } from '../../src/core/types.js';

const HEADER = 'tela_id;plataforma;elemento_id;seletor_tipo;seletor;tela_nome;elemento_nome;tipo;seletor_reserva;texto_visivel;ancora;acao;destino_tela_id;sinonimos;dado_exemplo;sensivel;bloqueado';
const CSV = `﻿${HEADER}
home;android;atalho_pix;accessibility_id;home_pix;Início;Atalho Pix;botao;text=Pix;Pix;sim;tocar;pix;enviar dinheiro|transferir;;nao;nao
home;android;txt_saldo;accessibility_id;home_saldo;Início;Saldo;texto;;Saldo disponível;sim;;;;;sim;nao
pix;android;btn_chave;accessibility_id;pix_chave;Área Pix;Pagar com chave;botao;;Pagar com chave;sim;tocar;pix_valor;;;nao;nao
pix_valor;android;campo_valor;accessibility_id;pix_valor_input;Valor;Campo valor;campo;;Valor;nao;digitar;;;{valor_minimo};nao;nao
pix_valor;android;btn_confirmar;accessibility_id;pix_confirmar;Valor;Confirmar;botao;;Confirmar Pix;nao;;;;;nao;sim`;

describe('CSV de conhecimento', () => {
  it('lê BOM, ; e aspas', () => {
    const { headers, rows } = parseCsv('﻿a;b\n"x;1";"di""z"\n');
    expect(headers).toEqual(['a', 'b']);
    expect(rows).toEqual([['x;1', 'di"z']]);
  });

  it('valida no dry-run sem gravar', () => {
    const bad = `${HEADER}
home;android;a;accessibility_id;x;;;botao;;;;;;;;;
home;android;a;accessibility_id;x;;;botao;;;;;;;;;
Home;celular;b;css2;x;;;;;;;voar;nao_existe;;123.456.789-09;sim;
pix;android;c;xpath;//a;;;botao;;;sim;tocar;;;;nao;sim`;
    const { rows, missing } = toRows(bad);
    const r = validateRows(rows, new Set(), [], missing);
    const msgs = r.linhas.flatMap((l) => l.mensagens).join(' | ');
    expect(r.erros).toBe(2);
    expect(msgs).toMatch(/repetido/);
    expect(msgs).toMatch(/plataforma inválida/);
    expect(msgs).toMatch(/seletor_tipo inválido/);
    expect(msgs).toMatch(/acao inválida/);
    expect(msgs).toMatch(/dado pessoal real/);
    expect(msgs).toMatch(/xpath é frágil/);
    expect(msgs).toMatch(/bloqueado com ação/);
  });

  it('mapeia colunas de outra ferramenta por YAML', () => {
    const mapping = loadMapping('colunas:\n  Tela: tela_id\n  SO: plataforma\n  Id: elemento_id\n  Tipo seletor: seletor_tipo\n  Valor: seletor\nvalores:\n  plataforma:\n    Android: android');
    const { rows, missing } = toRows('Tela,SO,Id,Tipo seletor,Valor\nhome,Android,pix,accessibility_id,home_pix', mapping);
    expect(missing).toEqual([]);
    expect(rows[0]).toMatchObject({ tela_id: 'home', plataforma: 'android', seletor: 'home_pix' });
  });

  it('importa com upsert, cria transições e âncoras; reimportar não altera nada', async () => {
    const db = new MemoryDb();
    const store = new MapStore(db);
    const { rows } = toRows(CSV);
    const report = validateRows(rows);
    expect(report.erros).toBe(0);
    const r1 = await importRows(store, db, rows, report, 'teste');
    expect(r1).toMatchObject({ telasCriadas: 3, elementosCriados: 5, transicoes: 2 });
    const home = (await store.get('android.home'))!;
    expect(home.anchors).toEqual(['Pix', 'Saldo disponível']);
    expect(home.elements[0].synonyms).toEqual(['enviar dinheiro', 'transferir']);
    expect((await store.get('android.pix_valor'))!.elements.find((e) => e.id === 'btn_confirmar')!.blocked).toBe(true);
    const r2 = await importRows(store, db, rows, report, 'teste');
    expect(r2).toMatchObject({ telasCriadas: 0, elementosCriados: 0, elementosAtualizados: 0 });
    // ida e volta
    const out = exportCsv(await store.screens());
    const db2 = new MemoryDb(); const s2 = new MapStore(db2);
    const back = toRows(out);
    await importRows(s2, db2, back.rows, validateRows(back.rows), 't');
    expect(exportCsv(await s2.screens())).toBe(out);
  });

  it('confere o CSV contra a tela real', async () => {
    const db = new MemoryDb(); const store = new MapStore(db);
    const csv = `${HEADER}
pix;web;b1;role;button|Pagar com chave;Área Pix;;botao;;Pagar com chave;sim;tocar;;;;nao;nao
pix;web;b2;role;button|Ler QR;Área Pix;;botao;;Ler QR Code;nao;tocar;;;;nao;nao
pix;web;b3;role;button|Agendados;Área Pix;;botao;;Agendados;nao;tocar;;;;nao;nao`;
    const { rows } = toRows(csv);
    await importRows(store, db, rows, validateRows(rows), 't');
    const screen = (await store.get('web.pix'))!;
    const snap = normalize({ platform: 'web', root: parseAriaSnapshot('- heading "Área Pix"\n- button "Pagar com chave"\n- button "Ler QR Code"\n- button "Minhas chaves"'), takenAt: 0 });
    expect(reconcile(screen, snap)).toEqual({ confirmado: 1, divergente: 1, novo: 1, nao_encontrado: 1 });
  });
});

describe('objetivo em português', () => {
  it('extrai valor, chave, verificações e intenção de concluir', () => {
    const p = parseObjective('Fazer Pix de R$ 1.250,50 para a chave teste@ailos.coop até o comprovante e verificar que aparece "Pix enviado"');
    expect(p.amountBrl).toBe(1250.5);
    expect(p.inputs).toMatchObject({ valor: '1250,50', chave: 'teste@ailos.coop' });
    expect(p.assertions).toEqual([{ kind: 'aparece', text: 'Pix enviado' }]);
    expect(p.complete).toBe(true);
    expect(parseObjective('Fazer Pix até a confirmação').complete).toBe(false);
  });

  it('sinônimos do CSV levam à tela certa sem IA', async () => {
    const db = new MemoryDb(); const store = new MapStore(db);
    const { rows } = toRows(CSV);
    await importRows(store, db, rows, validateRows(rows), 't');
    const ranked = scoreScreens(await store.screens(), 'enviar dinheiro');
    expect(ranked[0].screen.id).toBe('android.pix');
  });
});

describe('geração de specs e drivers', () => {
  const run: RunResult = {
    runId: 'r1', kind: 'objetivo', platform: 'android', status: 'passou', startedAt: 0, endedAt: 1, costUsd: 0, assertions: ['Pix enviado'],
    steps: [
      { index: 1, screenId: 'a', layer: 'hash', decidedBy: 'grafo', ms: 1, costUsd: 0, action: { kind: 'tap', selector: { type: 'accessibility_id', value: 'home_pix' }, label: 'Pix' } },
      { index: 2, screenId: null, layer: 'hash', decidedBy: 'regra', ms: 1, costUsd: 0, action: { kind: 'tap', selector: { type: 'text', value: 'Agora não' }, optional: true } },
      { index: 3, screenId: 'b', layer: 'hash', decidedBy: 'regra', ms: 1, costUsd: 0, action: { kind: 'type', selector: { type: 'id', value: 'app:id/valor' }, text: '${VALOR=0,01}' } },
      { index: 4, screenId: 'b', layer: 'hash', decidedBy: 'regra', ms: 1, costUsd: 0, action: { kind: 'type', selector: { type: 'id', value: 'app:id/otp' }, text: '${OTP}' } },
      { index: 5, screenId: 'b', layer: 'hash', decidedBy: 'regra', ms: 1, costUsd: 0, action: { kind: 'keypad', text: '${SENHA}' } },
    ],
  };
  it('WebdriverIO: seletores do mapa, massa por variável, OTP pelo gateway, diálogo opcional', () => {
    const spec = webdriverioSpec({ title: 'Pix', run, platform: 'android' });
    expect(spec).toContain('await tap("~home_pix")');
    expect(spec).toContain('if (await $("android=new UiSelector().text(\\"Agora não\\")").isExisting())');
    expect(spec).toContain('setValue(process.env.VALOR ?? "0,01")');
    expect(spec).toContain('setValue(await otp())');
    expect(spec).toContain('typeKeypad(process.env.SENHA ?? "")');
    expect(spec).toContain('textContains(Pix enviado)');
  });
  it('Playwright: getByRole', () => {
    const spec = playwrightSpec({ title: 'x', run: { ...run, platform: 'web', steps: [{ ...run.steps[0], action: { kind: 'tap', selector: { type: 'role', value: 'button|Pix' } } }] } });
    expect(spec).toContain('page.getByRole("button", { name: "Pix", exact: true }).click()');
    expect(spec).toContain('expect(page.getByText("Pix enviado"');
  });
  it('capacidades do BrowserStack e seletores Appium', () => {
    const caps = buildCapabilities({ platform: 'android', appId: 'br.coop.ailos.hml', app: 'bs://abc', browserstack: { user: 'u', key: 'k', device: 'Galaxy S23', osVersion: '14.0' } });
    expect(caps).toMatchObject({ platformName: 'Android', 'appium:automationName': 'UiAutomator2', 'appium:app': 'bs://abc', 'appium:waitForIdleTimeout': 100 });
    expect((caps['bstack:options'] as Record<string, unknown>).deviceName).toBe('Galaxy S23');
    expect(wdioSelector('ios', { type: 'text', value: 'Pix' })).toBe('-ios predicate string:label == "Pix" OR value == "Pix"');
    expect(wdioSelector('android', { type: 'id', value: 'a:id/b' })).toBe('android=new UiSelector().resourceId("a:id/b")');
  });
});
