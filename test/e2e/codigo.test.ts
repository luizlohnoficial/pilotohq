import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { demoContext } from './helpers.js';
import { crawl } from '../../src/agent/crawler.js';
import { crawlerHints, lastReport, runCodeMapping } from '../../src/code/index.js';

/**
 * E17 ponta a ponta: mapeia o app de demonstração no Chrome, lê o código Flutter (fixture)
 * e concilia. Prova que o código nunca vai para a IA e que o mapa aprende com ele.
 */
const FIXTURE = join(__dirname, '../fixtures/flutter-app');
let env: Awaited<ReturnType<typeof demoContext>>;

beforeAll(async () => {
  env = await demoContext({ config: { pastaTrabalho: mkdtempSync(join(tmpdir(), 'pilothq-')) } });
  const s = await env.ctx.session('local-web');
  await crawl(s, { maxSteps: 150 });
  await s.close?.();
}, 180_000);
afterAll(async () => { await env.close(); });

describe('mapeamento pelo código (E17)', () => {
  it('concilia código e device sem chamar a IA e ensina o mapa', async () => {
    const callsAntes = env.ai.calls.length;
    const r = await runCodeMapping(env.ctx, { caminho: FIXTURE, plataformas: ['web'], autor: 'teste' });
    expect(env.ai.calls.length).toBe(callsAntes);
    expect(r.iaUsada).toBe(false);
    const c = r.conciliacao[0];
    const st = Object.fromEntries(c.telas.map((t) => [t.classe, t.estado]));
    for (const k of ['BoasVindasPage', 'CpfPage', 'HomePage', 'PixPage', 'CartoesPage', 'FaturaPage']) expect(st[k]).toBe('confirmada');
    expect(st.SegurosPage).toBe('so_codigo');
    expect(c.cobertura.confirmadas).toBeGreaterThanOrEqual(10);
    const seg = c.caminhos.find((x) => x.classe === 'SegurosPage')!;
    expect(seg.passos[0].tocar).toBe('Seguros');
    expect(r.segredos).toHaveLength(1);
    expect(JSON.stringify(r)).not.toContain('AIzaSy');

    const screens = await env.ctx.store.screens('web');
    const cpf = screens.find((x) => x.codigo?.classe === 'CpfPage')!;
    expect(cpf.tags).toContain('codigo');
    expect(cpf.elements.find((e) => e.editable && /cpf/i.test(e.label))!.regras?.mascara).toBe('###.###.###-##');
    expect((await lastReport(env.ctx))!.commit).toBe(r.commit);
    expect(await crawlerHints(env.ctx.db, 'web')).toContain('Seguros');
  }, 60_000);
});
