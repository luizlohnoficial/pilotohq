import { describe, expect, it } from 'vitest';
import { MemoryDb } from '../../src/core/db.js';
import { MapStore } from '../../src/map/store.js';
import { Recognizer } from '../../src/perception/recognizer.js';
import { normalize } from '../../src/perception/normalize.js';
import { parseAriaSnapshot } from '../../src/perception/parse.js';
import { AiGateway, FunctionProvider } from '../../src/ai/gateway.js';
import { Ledger } from '../../src/costs/ledger.js';
import { Lru, metrics } from '../../src/core/metrics.js';
import { maskPng, dhash } from '../../src/perception/phash.js';
import { PNG } from 'pngjs';

const snap = (yaml: string) => normalize({ platform: 'web', root: parseAriaSnapshot(yaml), takenAt: 0 });

describe('caches para velocidade', () => {
  it('caminho no grafo: calcula uma vez, reaproveita, e invalida quando o mapa muda', async () => {
    const store = new MapStore(new MemoryDb());
    await store.addTransition('a', 'x', 'b', 'tap', 10);
    await store.addTransition('b', 'y', 'c', 'tap', 10);
    const before = { ...metrics.caminho };
    expect((await store.path('a', 'c'))!.map((t) => t.to)).toEqual(['b', 'c']);
    await store.path('a', 'c');
    expect(metrics.caminho.cache - before.cache).toBe(1);
    await store.addTransition('a', 'z', 'c', 'tap', 10); // atalho novo invalida o cache
    expect((await store.path('a', 'c'))!.map((t) => t.to)).toEqual(['c']);
  });

  it('reconhecimento: o que custou Jaccard vira hash exato na próxima vez', async () => {
    const store = new MapStore(new MemoryDb());
    const base = snap('- heading "Área Pix"\n- button "Pagar com chave"\n- button "Ler QR Code"\n- button "Minhas chaves"\n- button "Voltar"');
    const s = await store.createFromSnapshot(base, 'Área Pix');
    const rec = new Recognizer(store);
    const changed = snap('- heading "Área Pix"\n- button "Pagar com chave"\n- button "Ler QR Code"\n- button "Minhas chaves"\n- button "Pix agendado"\n- button "Voltar"');
    expect((await rec.recognize(changed)).layer).toBe('jaccard');
    const again = await rec.recognize(changed);
    expect(again).toMatchObject({ screenId: s.id, layer: 'hash' });
    expect((await store.get(s.id))!.knownSignatures).toContain(changed.signature);
  });

  it('IA: cache em memória na frente do banco', async () => {
    const db = new MemoryDb();
    const p = new FunctionProvider('anthropic', () => '{"ok":1}');
    const gw = new AiGateway(db, new Ledger(db), { anthropic: p });
    const m0 = metrics.cacheIa.memoria;
    await gw.ask({ task: 'planejar', system: 's', prompt: 'mesma pergunta' });
    const r = await gw.ask({ task: 'planejar', system: 's', prompt: 'mesma pergunta' });
    expect(r.cached).toBe(true);
    expect(metrics.cacheIa.memoria - m0).toBe(1);
    // outro processo (gateway novo, mesmo banco) acha no banco
    const gw2 = new AiGateway(db, new Ledger(db), { anthropic: p });
    expect((await gw2.ask({ task: 'planejar', system: 's', prompt: 'mesma pergunta' })).cached).toBe(true);
    expect(p.calls).toHaveLength(1);
  });

  it('LRU descarta o mais antigo', () => {
    const l = new Lru<number>(2);
    l.set('a', 1); l.set('b', 2); l.get('a'); l.set('c', 3);
    expect(l.get('b')).toBeUndefined();
    expect(l.get('a')).toBe(1);
  });
});

describe('evidência sem dado pessoal', () => {
  it('tarja de preto as áreas sensíveis da captura', () => {
    const png = new PNG({ width: 20, height: 20 });
    png.data.fill(255);
    const out = PNG.sync.read(maskPng(PNG.sync.write(png), [[0, 0, 10, 10]], 1));
    expect(out.data[0]).toBe(0);
    expect(out.data[(15 * 20 + 15) * 4]).toBe(255);
    expect(dhash(PNG.sync.write(out))).toHaveLength(16);
  });
});
