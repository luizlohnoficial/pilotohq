import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { parseAndroid, parseAriaSnapshot, parseIos } from '../../src/perception/parse.js';
import { normalize, shapeOf, weightedJaccard } from '../../src/perception/normalize.js';
import { checkTransient } from '../../src/perception/transient.js';
import { dhash, hamming } from '../../src/perception/phash.js';
import { Recognizer } from '../../src/perception/recognizer.js';
import { MapStore } from '../../src/map/store.js';
import { MemoryDb } from '../../src/core/db.js';
import { AiGateway, FunctionProvider } from '../../src/ai/gateway.js';
import { Ledger } from '../../src/costs/ledger.js';
import type { RawSnapshot } from '../../src/core/types.js';

const fx = (f: string) => readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8');
const web = (yaml: string): RawSnapshot => ({ platform: 'web', app: 'localhost', root: parseAriaSnapshot(yaml), takenAt: 0 });

describe('parse', () => {
  it('lê o page source do Android com Semantics do Flutter', () => {
    const root = parseAndroid(fx('android-login.xml'));
    const flat: string[] = [];
    const walk = (n: typeof root) => { if (n.label) flat.push(`${n.role}:${n.label}`); n.children.forEach(walk); };
    walk(root);
    expect(flat).toContain('button:Entrar');
    expect(flat).toContain('textbox:Código & token');
    expect(flat).toContain('text:Digite sua senha');
  });

  it('lê o page source do iOS e ignora elementos invisíveis', () => {
    const snap = normalize({ platform: 'ios', root: parseIos(fx('ios-home.xml')), takenAt: 0 });
    expect(snap.title).toBe('Início');
    expect(snap.elements.map((e) => e.label)).not.toContain('Oculto');
    const pix = snap.elements.find((e) => e.label === 'Pix')!;
    expect(pix.selector).toEqual({ type: 'accessibility_id', value: 'home_pix' });
  });

  it('lê o ariaSnapshot do Playwright', () => {
    const root = parseAriaSnapshot(`- heading "Área Pix" [level=1]\n- button "Pagar com chave"\n- link "Ajuda":\n  - /url: /ajuda\n- textbox "Chave \\"Pix\\""\n- text: Saldo R$ 10,00`);
    expect(root.children.map((c) => `${c.role}:${c.label}`)).toEqual(['heading:Área Pix', 'button:Pagar com chave', 'link:Ajuda', 'textbox:Chave "Pix"', 'text:Saldo R$ 10,00']);
  });
});

describe('normalize', () => {
  it('G2: troca valores dinâmicos por marcadores', () => {
    expect(shapeOf('Saldo disponível R$ 1.234,56')).toBe('Saldo disponível R$ <valor>');
    expect(shapeOf('Olá, Maria Silva')).toBe('Olá, <nome>');
    expect(shapeOf('Vence em 10/12/2026 às 14:30')).toBe('Vence em <data> às <hora>');
    expect(shapeOf('CPF 123.456.789-09')).toBe('CPF <cpf>');
  });

  it('G1: teclado embaralhado gera a mesma assinatura em qualquer ordem', () => {
    const a = normalize({ platform: 'android', root: parseAndroid(fx('android-login.xml')), takenAt: 0 });
    const shuffled = fx('android-login.xml').replace('content-desc="7"', 'content-desc="X"').replace('content-desc="5"', 'content-desc="7"').replace('content-desc="X"', 'content-desc="5"');
    const b = normalize({ platform: 'android', root: parseAndroid(shuffled), takenAt: 0 });
    expect(a.signature).toBe(b.signature);
    const keypad = a.elements.find((e) => e.role === 'keypad')!;
    expect(keypad.keypad).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(a.elements.filter((e) => /^[0-9]$/.test(e.label))).toHaveLength(0);
  });

  it('G8: listas de tamanho variável viram um modelo', () => {
    const list = (n: number) => web(`- heading "Seus cartões" [level=1]\n- list:\n${Array.from({ length: n }, (_, i) => `  - listitem:\n    - button "Cartão final ${1000 + i * 7}"`).join('\n')}\n- button "Voltar"`);
    const two = normalize(list(2)), four = normalize(list(4));
    expect(two.signature).toBe(four.signature);
    expect(four.elements.find((e) => e.shape === 'item de lista')!.count).toBe(4);
  });

  it('usa seletor por id no Android quando existe', () => {
    const snap = normalize({ platform: 'android', root: parseAndroid(fx('android-login.xml')), takenAt: 0 });
    expect(snap.elements.find((e) => e.label === 'Entrar')!.selector).toEqual({ type: 'id', value: 'br.coop.ailos.hml:id/btn_entrar' });
  });

  it('Jaccard ponderado', () => {
    expect(weightedJaccard(['a', 'b'], ['a', 'b'])).toBe(1);
    expect(weightedJaccard(['a', 'a', 'b'], ['a', 'b'])).toBeCloseTo(2 / 3);
  });
});

describe('transitórios', () => {
  it('espera enquanto carrega e trata diálogos sem IA', () => {
    expect(checkTransient(normalize(web('- progressbar "Carregando"\n- text: Carregando...'))).kind).toBe('wait');
    const bio = checkTransient(normalize(web('- heading "Ativar biometria?" [level=1]\n- button "Ativar"\n- button "Agora não"')));
    expect(bio.kind === 'act' && bio.action.label).toBe('Agora não');
    const home = checkTransient(normalize(web('- heading "Início"\n- text: Conta digital\n- button "Pix"\n- button "Cartões"\n- button "Extrato"\n- button "Investimentos"')));
    expect(home.kind).toBe('none');
  });
  it('dispensa diálogo de permissão do sistema', () => {
    const snap = normalize({ platform: 'android', app: 'com.android.permissioncontroller', root: parseAriaSnapshot('- button "Permitir"\n- button "Não permitir"'), takenAt: 0 });
    const v = checkTransient(snap);
    expect(v.kind === 'act' && v.action.label).toBe('Não permitir');
  });
});

describe('reconhecimento em camadas', () => {
  const setup = async (llm?: (p: string) => string) => {
    const db = new MemoryDb();
    const store = new MapStore(db);
    const provider = new FunctionProvider('anthropic', (r) => llm?.(r.prompt) ?? '{"tela":"nova"}');
    const gw = new AiGateway(db, new Ledger(db), { anthropic: provider });
    return { store, provider, rec: new Recognizer(store, gw) };
  };
  const pix = web('- heading "Área Pix" [level=1]\n- button "Pagar com chave"\n- button "Ler QR Code"\n- button "Minhas chaves"\n- button "Voltar"');

  it('camada 1: hash exato, sem IA', async () => {
    const { store, rec, provider } = await setup();
    const s = await store.createFromSnapshot(normalize(pix), 'Área Pix');
    const r = await rec.recognize(normalize(pix));
    expect(r).toMatchObject({ screenId: s.id, layer: 'hash' });
    expect(provider.calls).toHaveLength(0);
  });

  it('camada 2: Jaccard quando o build muda um botão', async () => {
    const { store, rec } = await setup();
    const s = await store.createFromSnapshot(normalize(pix), 'Área Pix');
    const changed = web('- heading "Área Pix" [level=1]\n- button "Pagar com chave"\n- button "Ler QR Code"\n- button "Minhas chaves"\n- button "Pix agendado"\n- button "Voltar"');
    expect(await rec.recognize(normalize(changed))).toMatchObject({ screenId: s.id, layer: 'jaccard' });
  });

  it('âncoras do CSV reconhecem sem IA', async () => {
    const { store, rec } = await setup();
    const s = await store.createFromSnapshot(normalize(web('- heading "Outra"\n- button "X"')), 'Pix CSV');
    s.signature = 'csv:x'; s.tokens = []; s.anchors = ['Pagar com chave', 'Minhas chaves'];
    await store.save(s);
    expect(await rec.recognize(normalize(pix))).toMatchObject({ screenId: s.id, layer: 'hash' });
  });

  it('camada 4: LLM só quando é ambíguo, e resposta inválida não passa', async () => {
    const { store, rec, provider } = await setup((p) => (p.includes('web.pix_a') ? '{"tela":"web.pix_b"}' : '{"tela":"nova"}'));
    const a = normalize(web('- heading "Pix"\n- button "Pagar"\n- button "Voltar"\n- button "A"'));
    const b = normalize(web('- heading "Pix"\n- button "Pagar"\n- button "Voltar"\n- button "B"'));
    await store.createFromSnapshot(a, 'pix a');
    await store.createFromSnapshot(b, 'pix b');
    const c = normalize(web('- heading "Pix"\n- button "Pagar"\n- button "Voltar"\n- button "C"'));
    const r = await rec.recognize(c);
    expect(r.layer).toBe('llm');
    expect(r.screenId).toBe('web.pix_b');
    expect(provider.calls.length).toBeGreaterThan(0);
  });

  it('tela sem parecido é nova, sem IA', async () => {
    const { store, rec, provider } = await setup();
    await store.createFromSnapshot(normalize(pix), 'Área Pix');
    const r = await rec.recognize(normalize(web('- heading "Investimentos"\n- button "Resgatar"\n- button "Aplicar"')));
    expect(r).toMatchObject({ screenId: null, layer: 'nova' });
    expect(provider.calls).toHaveLength(0);
  });
});

describe('hash perceptual', () => {
  it('imagens iguais têm distância 0 e diferentes, distância grande', () => {
    const img = (fn: (x: number, y: number) => number) => {
      const png = new PNG({ width: 90, height: 160 });
      for (let y = 0; y < 160; y++) for (let x = 0; x < 90; x++) { const i = (y * 90 + x) * 4; const v = fn(x, y); png.data[i] = png.data[i + 1] = png.data[i + 2] = v; png.data[i + 3] = 255; }
      return PNG.sync.write(png);
    };
    const a = img((x) => x * 2), b = img((x) => x * 2 + 3), c = img((x) => 255 - x * 2);
    expect(hamming(dhash(a), dhash(b))).toBe(0);
    expect(hamming(dhash(a), dhash(c))).toBeGreaterThan(40);
  });
  it('lê o texto de alertas e status, mas não o valor digitado num campo', () => {
    const s = normalize(web('- heading "Digite sua senha" [level=1]\n- alert: Senha incorreta\n- status: Carregando\n- textbox "CPF": 123.456.789-09'));
    expect(s.elements.map((e) => [e.role, e.label])).toEqual(expect.arrayContaining([['alert', 'Senha incorreta'], ['status', 'Carregando'], ['textbox', 'CPF']]));
  });
});
