import { describe, expect, it } from 'vitest';
import { MemoryDb } from '../../src/core/db.js';
import { MapStore } from '../../src/map/store.js';
import { loadConfig, journeyFor } from '../../src/core/config.js';
import { journeysToCsv, mergeJourneys, normalizeJourney, parseJourneys, reassignScreens, renameJourneyHistory, validateJourneys } from '../../src/core/journeys.js';
import { normalize } from '../../src/perception/normalize.js';
import { parseAriaSnapshot } from '../../src/perception/parse.js';

const snap = (t: string) => normalize({ platform: 'web', root: parseAriaSnapshot(`- heading "${t}"\n- button "Voltar"`), takenAt: 0 });

describe('jornadas', () => {
  it('telas escolhidas a dedo valem antes da regra', () => {
    const cfg = loadConfig('/x.yaml', { jornadas: [{ nome: 'Pix', telas: 'pix' }, { nome: 'Especial', telasFixas: ['web.area_pix'] }] });
    expect(journeyFor(cfg, 'web.area_pix', 'Área Pix')).toBe('Especial');
    expect(journeyFor(cfg, 'web.pix_valor', 'Valor')).toBe('Pix');
    expect(journeyFor(cfg, 'web.outra', 'Outra')).toBeUndefined();
  });

  it('valida nome, repetição, regra e criticidade', () => {
    expect(validateJourneys([{ nome: 'A', telas: 'a' }, { nome: 'a', telas: 'b' }])).toMatch(/repetida/);
    expect(validateJourneys([{ nome: 'A', telas: '(' }])).toMatch(/inválida/);
    expect(validateJourneys([{ nome: 'A' }])).toMatch(/regra ou de telas/);
    expect(validateJourneys([{ nome: 'A', telas: 'a', criticidade: 'urgente' as never }])).toMatch(/Criticidade/);
    expect(validateJourneys([{ nome: 'A', telas: 'a', criticidade: 'Média' as never }])).toBeNull();
  });

  it('importa CSV, JSON e YAML, e exporta ida e volta', () => {
    const csv = 'nome;descricao;criticidade;dono;regra_telas;telas_fixas;objetivos\nPix e pagamentos;Envio;alta;Squad Pag;pix|boleto;web.area_pix;Fazer Pix até a confirmação|Pagar boleto\n';
    const a = parseJourneys(csv);
    expect(a.formato).toBe('csv');
    expect(a.jornadas[0]).toMatchObject({ id: 'pix_e_pagamentos', criticidade: 'alta', telasFixas: ['web.area_pix'], objetivos: ['Fazer Pix até a confirmação', 'Pagar boleto'] });
    expect(parseJourneys(journeysToCsv(a.jornadas)).jornadas).toEqual(a.jornadas);
    expect(parseJourneys('[{"nome":"Cartões","telas":"cart"}]').formato).toBe('json');
    expect(parseJourneys('- nome: Cartões\n  telas: cart\n').jornadas[0].nome).toBe('Cartões');
  });

  it('mesclar atualiza pelo nome; substituir remove as que não vieram', () => {
    const cur = [normalizeJourney({ nome: 'Pix', telas: 'pix' }), normalizeJourney({ nome: 'Cartões', telas: 'cart' })];
    const m = mergeJourneys(cur, [normalizeJourney({ nome: 'pix', telas: 'pix|boleto' }), normalizeJourney({ nome: 'Extrato', telas: 'extrato' })], 'mesclar');
    expect(m).toMatchObject({ novas: ['Extrato'], atualizadas: ['pix'], removidas: [] });
    expect(m.jornadas.map((j) => j.id)).toEqual(['pix', 'cartoes', 'extrato']);
    const s = mergeJourneys(cur, [normalizeJourney({ nome: 'Pix', telas: 'pix' })], 'substituir');
    expect(s.removidas).toEqual(['Cartões']);
    expect(s.atualizadas).toEqual([]);
  });

  it('mudança de jornada reatribui as telas e renomear leva o histórico junto', async () => {
    const db = new MemoryDb(); const store = new MapStore(db);
    const a = await store.createFromSnapshot(snap('Área Pix'), 'Área Pix');
    const b = await store.createFromSnapshot(snap('Fatura atual'), 'Fatura atual');
    b.journey = 'Herdada'; await store.save(b);
    const cfg = loadConfig('/x.yaml', { jornadas: [{ nome: 'Pix', telas: 'pix' }] });
    expect(await reassignScreens(store, cfg)).toBe(2); // Pix entra; "Herdada" não existe mais
    expect((await store.get(a.id))!.journey).toBe('Pix');
    expect((await store.get(b.id))!.journey).toBeUndefined();
    await db.put('cost_ledger', 'c1', { id: 'c1', journey: 'Pix', usd: 1 });
    await db.put('runs', 'r1', { runId: 'r1', journey: 'Pix' });
    expect(await renameJourneyHistory(db, 'Pix', 'Pix e pagamentos')).toBe(2);
    expect((await db.get<{ journey: string }>('cost_ledger', 'c1'))!.journey).toBe('Pix e pagamentos');
  });
});
