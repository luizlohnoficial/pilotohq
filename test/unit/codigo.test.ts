import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { cpSync, mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseDart } from '../../src/code/dart.js';
import { analyzeFlutter, type CodeAnalysis } from '../../src/code/flutter.js';
import { scanSecrets } from '../../src/code/secrets.js';
import { learnInto, reconcile, sampleValues } from '../../src/code/reconcile.js';
import { diffAnalyses, prComment } from '../../src/code/diff.js';
import { checkout, validateRepoConfig } from '../../src/code/repo.js';
import { runCodeDiff } from '../../src/code/index.js';
import { commentOnPullRequest, prTarget } from '../../src/integrations/azure.js';
import { validateSection } from '../../src/server/validate-settings.js';
import type { Screen } from '../../src/map/store.js';

const FIXTURE = join(__dirname, '../fixtures/flutter-app');
let a: CodeAnalysis;
beforeAll(() => { a = analyzeFlutter(FIXTURE); });
const tela = (cls: string) => a.telas.find((t) => t.classe === cls)!;
const edge = (de: string, para: string) => a.arestas.find((e) => e.de === de && e.para === para);

describe('leitor de Dart', () => {
  it('tira comentários (inclusive aninhados) e cataloga strings com interpolação', () => {
    const src = parseDart('x.dart', `// context.go('/a');\n/* fora /* dentro */ ainda */ final s = 'Olá, $nome!'; final r = r'C:\\$x'; final t = """três\nlinhas"""; final u = "\${a.b} fim";`);
    expect(src.code).not.toContain('context.go');
    expect(src.strings.map((s) => s.value)).toEqual(['Olá, <x>!', 'C:\\$x', 'três\nlinhas', '<x> fim']);
    expect(src.strings[0].interpolated).toBe(true);
    expect(src.bare).not.toContain('Olá');
  });
});

describe('mapeamento pelo código Flutter (fixture)', () => {
  it('acha as telas, as rotas (com constantes e rotas aninhadas) e a tela inicial', () => {
    expect(a.telas).toHaveLength(21);
    expect(tela('BoasVindasPage')).toMatchObject({ nome: 'Bem-vindo à Cooperativa Demo', rotas: ['/'], inicial: true });
    expect(tela('CpfPage').rotas).toEqual(['/cpf']);
    expect(tela('PixChavePage')).toMatchObject({ rotas: ['/pix/chave'], nomesRota: ['pix-chave'] });
    expect(tela('CartaoPage')).toMatchObject({ rotas: ['/cartoes/:id'], parametros: ['id'] });
    expect(tela('FaturaPage').rotas).toEqual(['/cartoes/:id/fatura']);
    expect(a.rotasSemTela).toEqual(['/emprestimos']);
    expect(a.flavors).toEqual(['hml', 'prd']);
    expect(a.l10n).toMatchObject({ idioma: 'pt', chaves: 7 });
    expect(a.telas.some((t) => t.classe === 'BotaoPrincipal')).toBe(false);
  });

  it('lê os elementos: textos do .arb em português, Keys, Semantics e botão próprio do projeto', () => {
    const bv = tela('BoasVindasPage');
    expect(bv.elementos.find((e) => e.rotulo === 'Entrar')).toMatchObject({ widget: 'BotaoPrincipal', identificador: 'boas_vindas_entrar' });
    expect(bv.elementos.find((e) => e.rotulo === 'Abrir conta')).toMatchObject({ chave: 'abrir_conta' });
    expect(JSON.stringify(a)).not.toContain('Sign in');
    expect(tela('HomePage').nome).toBe('Olá, <x>');
  });

  it('extrai as regras dos campos: máscara, validador (método e inline, l10n), tamanho e teclado', () => {
    const cpf = tela('CpfPage').elementos.find((e) => e.editavel)!;
    expect(cpf).toMatchObject({ rotulo: 'CPF', chave: 'campo_cpf', sensivel: true });
    expect(cpf.regras).toMatchObject({ mascara: '###.###.###-##', teclado: 'number', obrigatorio: true });
    expect(cpf.regras!.mensagens.sort()).toEqual(['CPF inválido', 'Informe o CPF']);
    const otp = tela('OtpPage').elementos.find((e) => e.editavel)!;
    expect(otp.regras).toMatchObject({ maxLength: 6, somenteDigitos: true });
    const valor = tela('PixValorPage').elementos.find((e) => e.editavel)!;
    expect(valor.regras!.mensagens).toEqual(['Informe o valor', 'O valor precisa ser maior que zero']);
  });

  it('monta o grafo de navegação com o botão que dispara cada ida', () => {
    expect(edge('BoasVindasPage', 'CpfPage')).toMatchObject({ gatilho: 'Entrar', via: 'go_router.push' });
    expect(edge('CpfPage', 'SenhaPage')).toMatchObject({ gatilho: 'Continuar' }); // via método _continuar
    expect(edge('BiometriaPage', 'HomePage')).toBeTruthy(); // goNamed('home')
    expect(edge('HomePage', 'PixPage')).toMatchObject({ gatilho: 'Pix', via: 'go_router.pushNamed' });
    expect(edge('PixPage', 'PixChavePage')).toMatchObject({ gatilho: 'Pagar com chave' });
    expect(edge('CartoesPage', 'CartaoPage')).toMatchObject({ gatilho: 'Cartão final <x>' }); // '/cartoes/$f' casa ':id'
    expect(a.arestas.some((e) => e.via.includes('nao-existe'))).toBe(false);
    expect(a.arestas).toHaveLength(23);
  });

  it('separa Android e iOS: tela atrás de Platform.isIOS é só iOS; o resto vale para os dois', () => {
    expect(tela('CarteiraPage')).toMatchObject({ plataformas: ['ios'], estilo: 'cupertino' });
    expect(edge('HomePage', 'CarteiraPage')!.plataforma).toBe('ios');
    expect(tela('HomePage').elementos.find((e) => e.rotulo === 'Sair')!.plataforma).toBeUndefined();
    expect(tela('SegurosPage').plataformas).toEqual(['android', 'ios']);
  });

  it('acha o segredo, mostra só o final e não deixa o valor virar texto de tela', () => {
    expect(a.segredos).toHaveLength(1);
    expect(a.segredos[0]).toMatchObject({ arquivo: 'lib/config/chaves.dart', linha: 3, tipo: 'Chave de API do Google', trecho: '••••E123' });
    const textos = JSON.stringify(a.telas);
    expect(textos).not.toContain('AIzaSy');
  });

  it('lista para o time do app os botões e campos sem identificador', () => {
    expect(a.lint.find((l) => l.tela === 'Quanto você quer enviar?' && l.widget === 'TextFormField')).toMatchObject({ motivo: 'Campo sem Key nem Semantics(identifier)', arquivo: 'lib/telas/pix.dart' });
    expect(a.lint.some((l) => l.rotulo === 'Abrir conta')).toBe(false);
    expect(a.identificacao.percentual).toBe(Math.round((a.identificacao.comIdentificador / a.identificacao.interativos) * 100));
  });

  it('não confunde placeholder ou variável de ambiente com segredo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'seg-'));
    writeFileSync(join(dir, 'a.dart'), "const apiKey = 'your_api_key';\nconst token = String.fromEnvironment('TOKEN');\nconst jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlYWJjZGVm';");
    const hits = scanSecrets(dir, [join(dir, 'a.dart')]);
    expect(hits.map((h) => h.tipo)).toEqual(['Token JWT']);
    rmSync(dir, { recursive: true });
  });
});

describe('conciliação com o mapa e aprendizado', () => {
  const s = (id: string, title: string, labels: { label: string; id?: string; editable?: boolean }[] = []): Screen => ({
    id, name: title, platform: 'android', signature: id, tokens: [], title, tags: [], anchors: [], source: 'crawler', visits: 1, updatedAt: 0,
    elements: [{ label: title, editable: false }, ...labels].map((l, i) => ({ id: `e${i}`, name: l.label, role: l.editable ? 'campo' : 'botao', label: l.label, selector: { type: 'accessibility_id', value: (l as { id?: string }).id ?? l.label }, editable: !!l.editable, clickable: !l.editable, synonyms: [], sensitive: false, blocked: false, source: 'crawler' })),
  });
  const mapa = [
    s('boas', 'Bem-vindo à Cooperativa Demo', [{ label: 'Entrar' }, { label: 'Abrir conta' }]),
    s('cpf', 'Acesse sua conta', [{ label: 'CPF', id: 'campo_cpf', editable: true }, { label: 'Continuar' }]),
    s('home', 'Olá, Maria Silva', [{ label: 'Pix' }, { label: 'Cartões' }, { label: 'Extrato' }, { label: 'Investimentos' }, { label: 'Seguros' }, { label: 'Sair' }]),
    s('pix', 'Área Pix', [{ label: 'Pagar com chave' }, { label: 'Ler QR Code' }, { label: 'Minhas chaves' }]),
    s('nativa', 'Permitir notificações?', [{ label: 'Permitir' }]),
  ];
  it('casa telas por título (com curinga), rótulos e Keys; separa só no código e só no device', () => {
    const r = reconcile(a, mapa, 'android');
    const st = Object.fromEntries(r.telas.map((t) => [t.classe, t.estado]));
    expect(st).toMatchObject({ BoasVindasPage: 'confirmada', CpfPage: 'confirmada', HomePage: 'confirmada', PixPage: 'confirmada', SegurosPage: 'so_codigo' });
    expect(r.telas.find((t) => t.classe === 'HomePage')!.telaId).toBe('home');
    expect(r.telas.some((t) => t.classe === 'CarteiraPage')).toBe(false); // só iOS
    expect(r.soDevice).toEqual([{ id: 'nativa', nome: 'Permitir notificações?' }]);
    expect(r.cobertura).toMatchObject({ telasCodigo: 20, confirmadas: 4, soCodigo: 16, soDevice: 1, percentual: 20 });
    expect(reconcile(a, mapa, 'ios').telas.some((t) => t.classe === 'CarteiraPage')).toBe(true);
  });
  it('sugere o caminho até a tela que só existe no código e prioriza esse rótulo no crawler', () => {
    const r = reconcile(a, mapa, 'android');
    const seg = r.caminhos.find((c) => c.classe === 'SegurosPage')!;
    expect(seg).toMatchObject({ desde: 'Olá, <x>', passos: [{ tela: 'Olá, <x>', tocar: 'Seguros' }, { tela: 'Seguros' }] });
    expect(r.preferirRotulos).toContain('Seguros');
  });
  it('gera testes a partir dos validadores e ensina o mapa (regras, exemplo e âncora)', () => {
    const r = reconcile(a, mapa, 'android');
    const objs = r.testesSugeridos.map((t) => t.objetivo);
    expect(objs).toContain('Na tela Acesse sua conta, preencher CPF com "123.456", continuar e verificar que aparece "CPF inválido"');
    expect(objs).toContain('Na tela Acesse sua conta, deixar CPF em branco, continuar e verificar que aparece "Informe o CPF"');
    expect(objs).toContain('Na tela Quanto você quer enviar?, preencher Valor com "0", continuar e verificar que aparece "O valor precisa ser maior que zero"');
    expect(objs).toContain('Abrir a tela Seguros e verificar que aparece "Seguros"');
    const cpf = structuredClone(mapa[1]);
    expect(learnInto(cpf, tela('CpfPage'))).toBe(true);
    const campo = cpf.elements.find((e) => e.editable)!;
    expect(campo).toMatchObject({ sample: '123.456.789-01', regras: { mascara: '###.###.###-##' } });
    expect(cpf.tags).toContain('codigo');
    expect(cpf.codigo).toEqual({ classe: 'CpfPage', arquivo: 'lib/telas/acesso.dart', rotas: ['/cpf'] });
    expect(cpf.anchors).toContain('Acesse sua conta');
    expect(learnInto(cpf, tela('CpfPage'))).toBe(false); // idempotente
    expect(sampleValues({ mensagens: [], maxLength: 6, somenteDigitos: true })).toEqual({ valido: '111111', invalido: '1111' });
  });
});

describe('repositório, diff por PR e comentário', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'app-flutter-'));
    mkdirSync(join(repo, 'app'));
    cpSync(FIXTURE, join(repo, 'app'), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git('add', '.'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'release/hml');
    const seg = join(repo, 'app/lib/telas/outras.dart');
    writeFileSync(seg, readFileSync(seg, 'utf8').replace("ElevatedButton(onPressed: () {}, child: const Text('Simular seguro')),", "ElevatedButton(key: const Key('seguro_simular'), onPressed: () {}, child: const Text('Simular seguro')),\n        TextButton(onPressed: () => context.push('/seguros/residencial'), child: const Text('Seguro residencial')),")
      + "\nclass SeguroResidencialPage extends StatelessWidget {\n  const SeguroResidencialPage({super.key});\n  @override\n  Widget build(BuildContext context) => Scaffold(appBar: AppBar(title: const Text('Seguro residencial')), body: const Text('Casa protegida'));\n}\n");
    const rotas = join(repo, 'app/lib/app/rotas.dart');
    writeFileSync(rotas, readFileSync(rotas, 'utf8').replace("GoRoute(path: Rotas.seguros, builder: (context, state) => const SegurosPage()),", "GoRoute(path: Rotas.seguros, builder: (context, state) => const SegurosPage()),\n    GoRoute(path: '/seguros/residencial', builder: (context, state) => const SeguroResidencialPage()),"));
    const acesso = join(repo, 'app/lib/telas/acesso.dart');
    writeFileSync(acesso, readFileSync(acesso, 'utf8').replace("return 'CPF inválido';", "return 'CPF incompleto';"));
    git('commit', '-qam', 'seguro residencial');
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('compara antes e depois e escreve o comentário do PR', async () => {
    const { diff, comentario } = await runCodeDiff(repo, 'main', 'release/hml', 'app');
    expect(diff.novas).toEqual([{ classe: 'SeguroResidencialPage', nome: 'Seguro residencial', rotas: ['/seguros/residencial'] }]);
    const seg = diff.alteradas.find((c) => c.classe === 'SegurosPage')!;
    expect(seg.mudancas).toEqual(expect.arrayContaining(['novo botão "Seguro residencial"', 'nova navegação para Seguro residencial pelo "Seguro residencial"']));
    expect(diff.alteradas.find((c) => c.classe === 'CpfPage')!.mudancas).toContain('regras do campo "CPF" mudaram');
    expect(diff.arquivos.sort()).toEqual(['app/lib/app/rotas.dart', 'app/lib/telas/acesso.dart', 'app/lib/telas/outras.dart']);
    expect(diff.remapear).toEqual(expect.arrayContaining(['SeguroResidencialPage', 'SegurosPage', 'CpfPage']));
    expect(comentario).toContain('**Novas**');
    expect(comentario).toContain('- Seguro residencial (`SeguroResidencialPage`, /seguros/residencial)');
    expect(diff.testesSugeridos).toContain('Na tela Acesse sua conta, preencher CPF com "123.456", continuar e verificar que aparece "CPF incompleto"');
    expect(prComment(diffAnalyses(a, a))).toMatch(/nenhuma tela do app mudou/);
  });

  it('faz clone raso da branch por URL e devolve o commit; atualiza na segunda vez', async () => {
    const work = mkdtempSync(join(tmpdir(), 'work-'));
    const co = await checkout({ tipo: 'git', url: `file://${repo}`, branch: 'release/hml', pastaApp: 'app' }, work);
    expect(co.commit).toBe(git('rev-parse', 'release/hml'));
    expect(analyzeFlutter(co.appDir).telas).toHaveLength(22);
    const again = await checkout({ tipo: 'git', url: `file://${repo}`, branch: 'main', pastaApp: 'app' }, work);
    expect(again.commit).toBe(git('rev-parse', 'main'));
    rmSync(work, { recursive: true, force: true });
  });

  it('valida a configuração e nunca mostra o token', async () => {
    expect(validateRepoConfig({ tipo: 'git', url: 'https://user:tok@dev.azure.com/o/p/_git/app' })).toMatch(/Não coloque usuário ou token na URL/);
    expect(validateRepoConfig({ tipo: 'git', url: 'http://x' })).toMatch(/HTTPS/);
    expect(validateRepoConfig({ tipo: 'git', url: 'https://x/y', pastaApp: '../fora' })).toMatch(/relativa/);
    expect(validateRepoConfig({ tipo: 'local' })).toMatch(/pasta/);
    expect(validateSection('codigo', { tipo: 'git', url: 'https://dev.azure.com/o/p/_git/app', branch: 'release/hml', token: 'x' })).toBeNull();
    expect(validateSection('codigo', { tipo: 'ftp' })).toMatch(/Código do app/);
    const err = await checkout({ tipo: 'git', url: 'file:///nao/existe/repo', token: 'TOKEN-SUPER-SECRETO-123' }, mkdtempSync(join(tmpdir(), 'w-'))).catch((e: Error) => e);
    expect(String((err as Error).message)).toMatch(/git clone falhou/);
    expect(String((err as Error).message)).not.toContain('TOKEN-SUPER-SECRETO-123');
  });

  it('comenta no PR do Azure Repos pela API de threads', async () => {
    const calls: { url?: string; auth?: string; body: string }[] = [];
    const srv = createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { calls.push({ url: q.url, auth: q.headers.authorization, body: b }); r.setHeader('content-type', 'application/json'); r.end('{"id":77}'); }); });
    await new Promise<void>((ok) => srv.listen(0, ok));
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const r = await commentOnPullRequest({ organizacao: 'org', projeto: 'Meu Projeto', pat: 'pat123' }, 'app-flutter', 42, '**PilotHQ**: teste', base);
    srv.close();
    expect(r.threadId).toBe(77);
    expect(calls[0].url).toBe('/org/Meu%20Projeto/_apis/git/repositories/app-flutter/pullRequests/42/threads?api-version=7.1');
    expect(calls[0].auth).toBe(`Basic ${Buffer.from(':pat123').toString('base64')}`);
    expect(JSON.parse(calls[0].body).comments[0]).toMatchObject({ content: '**PilotHQ**: teste', commentType: 1 });
  });

  it('no pipeline usa o token do build; fora dele, a configuração do Azure Boards', () => {
    const env = { SYSTEM_ACCESSTOKEN: 'tok-build', SYSTEM_COLLECTIONURI: 'https://dev.azure.com/ailos/', SYSTEM_TEAMPROJECT: 'App Ailos' };
    expect(prTarget(undefined, env)).toEqual({ organizacao: 'ailos', projeto: 'App Ailos', pat: 'tok-build' });
    expect(prTarget({ organizacao: 'o', projeto: 'p', pat: 'x' }, {})).toEqual({ organizacao: 'o', projeto: 'p', pat: 'x' });
    expect(prTarget(undefined, {})).toBeUndefined();
  });
});
