#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from './core/config.js';
import { AgentContext } from './agent/factory.js';
import { crawl } from './agent/crawler.js';
import { runObjective } from './agent/objective.js';
import { explore } from './agent/explorer.js';
import { exportCsv, importRows, loadMapping, toRows, validateRows } from './knowledge/csv.js';
import { Ledger } from './costs/ledger.js';
import { mapToHtml } from './map/export-html.js';
import { createApi } from './server/http.js';
import { runMaintenance } from './server/maintenance.js';
import { safeLog } from './ai/mask.js';
import { runChaos } from './agent/chaos.js';
import { parseFaults } from './drivers/driver.js';
import { playwrightSpec, webdriverioSpec } from './codegen/specs.js';
import type { Platform, RunResult } from './core/types.js';
import { slug } from './map/store.js';
import { runCodeDiff, runCodeMapping } from './code/index.js';
import { prTarget, commentOnPullRequest } from './integrations/azure.js';
import { runMcp } from './integrations/mcp.js';

const HELP = `PilotHQ — seus testes no piloto automático

Uso: pilothq <comando> [opções]   (o comando agente continua valendo)

  mapear     --alvo <alvo> [--incremental] [--passos N] [--minutos N]
  testar     "<objetivo em português>" --alvo <alvo> [--fluxo <id>] [--spec <pasta>] [--modo economico|ia_total]
  explorar   --alvo <alvo> [--minutos N] [--passos N] [--modo economico|ia_total]

  Modos: economico = mapa e regras primeiro, IA só no desvio (barato e rápido);
         ia_total  = a IA decide cada passo, como o DragonCrawl da Uber (se adapta a telas novas, custa mais).
  csv validar  <arquivo.csv> [--mapeamento m.yaml]
  csv importar <arquivo.csv> [--mapeamento m.yaml] [--usuario nome]
  csv exportar [--plataforma android|ios|web] [--saida arquivo.csv]
  mapa html    [--plataforma p] [--saida mapa.html]
  mapa versao  <build>            grava a versão atual do mapa
  mapa diff    <buildA> <buildB>
  custos     [--dias 30] [--jornada nome] [--csv]
  painel     [--porta 8787]
  mcp        [--url http://localhost:8787]
                                  servidor MCP (stdio) para pedir testes de outros assistentes;
                                  usa o token do painel em PILOTHQ_TOKEN e o mesmo controle de acesso
  ambiente   --alvo <alvo>        confere se o alvo é homologação
  caos       "<objetivo>" --alvo <alvo> --falhas "/api/x=erro500,/api/y=timeout,/api/z=lento3000"
  codigo analisar [--caminho <pasta>] [--plataforma android|ios]
                                  lê o código do app Flutter, concilia com o mapa e guarda o relatório
  codigo diff --base <ref> --head <ref> [--caminho <checkout>] [--pasta-app app] [--saida comentario.md] [--pr <id> --repositorio <nome>]
                                  telas afetadas entre dois commits; comenta no PR do Azure Repos com --pr
  codigo lint [--caminho <pasta>] [--minimo 80]
                                  botões e campos sem Key/Semantics; falha abaixo do mínimo (%)
  manutencao                      aplica a retenção (prompts 90 dias, evidências 30 dias)
  config mostrar                  configuração gerenciada (segredos mascarados)
  config importar <arquivo.yaml>  leva alvos, integrações, massa etc. de um YAML para o banco

As configurações (alvos, BrowserStack, IA, OTP, massa, segurança, custos, usuários) ficam no banco
e são editadas no painel. O agente.yaml só precisa de: banco e chaveCriptografia (ou AGENTE_CHAVE).

Opções gerais: --config agente.yaml  --build <versão>  --sem-ia
Alvos vêm do agente.yaml (local-android, bs-android, local-ios, bs-ios, local-web, bs-web).`;

async function main() {
  const { values: o, positionals: pos } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string' }, alvo: { type: 'string' }, build: { type: 'string' }, 'sem-ia': { type: 'boolean' },
      incremental: { type: 'boolean' }, passos: { type: 'string' }, minutos: { type: 'string' }, fluxo: { type: 'string' },
      spec: { type: 'string' }, modo: { type: 'string' }, falhas: { type: 'string' }, perfil: { type: 'string' }, mapeamento: { type: 'string' }, usuario: { type: 'string' }, plataforma: { type: 'string' },
      saida: { type: 'string' }, dias: { type: 'string' }, jornada: { type: 'string' }, csv: { type: 'boolean' }, porta: { type: 'string' },
      caminho: { type: 'string' }, base: { type: 'string' }, head: { type: 'string' }, 'pasta-app': { type: 'string' }, pr: { type: 'string' }, repositorio: { type: 'string' }, minimo: { type: 'string' }, url: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [cmd, sub, ...rest] = pos;
  if (!cmd || o.help) { console.log(HELP); return; }
  // O servidor MCP não abre o banco: fala com a API do painel, com o token do usuário.
  if (cmd === 'mcp') { await runMcp(o.url ?? process.env.PILOTHQ_URL ?? 'http://localhost:8787', process.env.PILOTHQ_TOKEN ?? process.env.AGENTE_TOKEN); return; }
  const config = loadConfig(o.config);
  if (o.build) config.build = o.build;
  if (o['sem-ia']) config.ia.desligada = true;
  const ctx = await new AgentContext(config).init();
  const out = (s: string) => (o.saida ? writeFileSync(o.saida, s) : process.stdout.write(s));
  const needAlvo = () => { if (!o.alvo) throw new Error('Informe --alvo'); return o.alvo; };
  const printRun = (r: RunResult) => {
    console.log(`\n${r.status.toUpperCase()} — ${r.kind}${r.objective ? `: ${r.objective}` : ''}`);
    console.log(`${r.steps.length} passos, ${((r.endedAt - r.startedAt) / 1000).toFixed(1)} s, custo US$ ${r.costUsd.toFixed(4)}`);
    const ai = r.steps.filter((s) => !['grafo', 'regra', 'nenhum'].includes(s.decidedBy)).length;
    console.log(`decisões sem IA: ${r.steps.length ? (((r.steps.length - ai) / r.steps.length) * 100).toFixed(1) : '100'}%`);
    if (r.message) console.log(r.message);
    for (const f of r.findings ?? []) console.log(`  falha ${f.kind}: ${f.detail}`);
  };

  try {
    switch (cmd) {
      case 'mapear': {
        const s = await ctx.session(needAlvo());
        const r = await crawl(s, { incremental: o.incremental, maxSteps: o.passos ? Number(o.passos) : undefined, maxMinutes: o.minutos ? Number(o.minutos) : undefined });
        if (config.build) await ctx.store.snapshotBuild(config.build);
        printRun(r);
        process.exitCode = r.status === 'passou' ? 0 : 1;
        break;
      }
      case 'testar': {
        const objective = [sub, ...rest].filter(Boolean).join(' ');
        if (!objective) throw new Error('Informe o objetivo entre aspas');
        const s = await ctx.session(needAlvo());
        const r = await runObjective(s, objective, { flowId: o.fluxo, modo: o.modo as 'economico' | 'ia_total' | undefined });
        printRun(r);
        if (o.spec && r.status === 'passou') {
          mkdirSync(o.spec, { recursive: true });
          const file = join(o.spec, `${slug(objective)}.${r.platform}.spec.ts`);
          writeFileSync(file, r.platform === 'web'
            ? playwrightSpec({ title: objective, run: r, url: config.alvos[o.alvo!]?.playwright?.url })
            : webdriverioSpec({ title: objective, run: r, platform: r.platform }));
          console.log(`spec gerado: ${file}`);
        }
        process.exitCode = r.status === 'passou' ? 0 : 1;
        break;
      }
      case 'explorar': {
        const s = await ctx.session(needAlvo());
        const r = await explore(s, { modo: o.modo as 'economico' | 'ia_total' | undefined, maxMinutes: o.minutos ? Number(o.minutos) : undefined, maxSteps: o.passos ? Number(o.passos) : undefined });
        printRun(r);
        break;
      }
      case 'csv': {
        if (sub === 'exportar') { out('﻿' + exportCsv(await ctx.store.screens(o.plataforma as Platform | undefined))); break; }
        const file = rest[0];
        if (!file) throw new Error('Informe o arquivo CSV');
        const mapping = loadMapping(o.mapeamento ? readFileSync(o.mapeamento, 'utf8') : undefined);
        const { rows, unknown, missing } = toRows(readFileSync(file, 'utf8'), mapping);
        const report = validateRows(rows, new Set((await ctx.store.screens()).map((x) => x.id)), unknown, missing);
        for (const l of report.linhas.filter((x) => x.nivel !== 'ok')) console.log(`linha ${l.linha} [${l.nivel}] ${l.mensagens.join('; ')}`);
        console.log(`\n${report.telas} telas, ${report.elementos} elementos: ${report.ok} ok, ${report.avisos} com aviso, ${report.erros} com erro${unknown.length ? `; colunas ignoradas: ${unknown.join(', ')}` : ''}`);
        if (sub === 'importar') {
          if (missing.length) throw new Error('Corrija as colunas obrigatórias antes de importar');
          const res = await importRows(ctx.store, ctx.db, rows, report, o.usuario ?? process.env.USER ?? 'cli', file);
          console.log(`importado: ${res.telasCriadas} telas novas, ${res.telasAtualizadas} atualizadas, ${res.elementosCriados} elementos novos, ${res.elementosAtualizados} alterados, ${res.transicoes} transições, ${res.ignoradas} linhas ignoradas`);
        }
        process.exitCode = report.erros ? 1 : 0;
        break;
      }
      case 'mapa': {
        if (sub === 'html') out(mapToHtml(await ctx.store.screens(o.plataforma as Platform | undefined), await ctx.store.transitions()));
        else if (sub === 'versao') console.log(`${await ctx.store.snapshotBuild(rest[0])} telas gravadas na versão ${rest[0]}`);
        else if (sub === 'diff') console.log(JSON.stringify(await ctx.store.diff(rest[0], rest[1]), null, 2));
        else throw new Error('Use: mapa html | mapa versao <build> | mapa diff <a> <b>');
        break;
      }
      case 'custos': {
        const days = Number(o.dias ?? 30);
        const f = { from: Date.now() - days * 86_400_000, journey: o.jornada };
        if (o.csv) { out(Ledger.toCsv(await ctx.ledger.entries(f))); break; }
        const s = await ctx.ledger.summary(days, { journey: o.jornada });
        const rate = config.custos.cambio ?? 0;
        console.log(`Últimos ${days} dias: US$ ${s.total.toFixed(4)} (IA ${s.ia.toFixed(4)}, device ${s.device.toFixed(4)})${rate ? ` ≈ R$ ${(s.total * rate).toFixed(2)}` : ''}`);
        console.log(`${s.runs} execuções, US$ ${s.perTest.toFixed(4)} por teste\n\nPor jornada:`);
        for (const j of await ctx.ledger.byJourney(f)) console.log(`  ${j.journey.padEnd(26)} ${String(j.runs).padStart(5)} exec  US$ ${j.total.toFixed(4).padStart(9)}  por teste US$ ${j.perTest.toFixed(4)}  IA ${j.aiCalls} chamadas`);
        console.log('\nIA por tarefa:');
        for (const t of await ctx.ledger.byTask(f)) console.log(`  ${t.task.padEnd(18)} ${String(t.calls).padStart(5)} chamadas  US$ ${t.usd.toFixed(5)}  ${JSON.stringify(t.byTier)}`);
        break;
      }
      case 'painel': {
        const api = createApi(ctx);
        const port = Number(o.porta ?? config.painel.porta);
        await api.listen(port);
        console.log(`Painel em http://localhost:${port}${config.painel.usuarios.length ? '' : '  (sem usuários no agente.yaml: modo local, todos são admin)'}`);
        await new Promise(() => {});
        break;
      }
      case 'config': {
        if (sub === 'mostrar') { console.log(JSON.stringify(await ctx.settings.masked(), null, 2)); break; }
        if (sub === 'importar') {
          const other = loadConfig(rest[0]);
          const pairs: [import('./core/settings.js').Section, unknown][] = [
            ['alvos', other.alvos], ['integracoes', other.integracoes], ['ia', other.ia], ['seguranca', other.seguranca], ['otp', other.otp],
            ['massa', other.massa], ['custos', other.custos], ['limites', other.limites], ['usuarios', other.painel.usuarios],
            ['azureBoards', other.azureBoards], ['teams', other.teams],
          ];
          for (const [sec, v] of pairs) if (v !== undefined && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && v && !Object.keys(v).length)) await ctx.settings.saveSection(sec, v, o.usuario ?? 'cli');
          console.log(`importado para o banco: versão ${(await ctx.settings.current())?.versao}`);
          break;
        }
        throw new Error('Use: config mostrar | config importar <arquivo.yaml>');
      }
      case 'caos': {
        const objective = [sub, ...rest].filter(Boolean).join(' ');
        if (!objective || !o.falhas) throw new Error('Use: caos "<objetivo>" --alvo <alvo> --falhas "/api/x=erro500,/api/y=timeout"');
        const s = await ctx.session(needAlvo());
        const rep = await runChaos(s, objective, parseFaults(o.falhas), { flowId: o.fluxo });
        console.log(`Referência sem falha: ${rep.referencia.status}`);
        for (const c of rep.casos) console.log(`  ${c.falha.url} ${c.falha.tipo}${c.falha.status ?? c.falha.atrasoMs ?? ''}: ${c.veredito.toUpperCase()} — ${c.detalhe}\n    ${c.causaProvavel}`);
        console.log(rep.resumo);
        process.exitCode = rep.casos.some((c) => c.veredito === 'fragil') ? 1 : 0;
        break;
      }
      case 'codigo': {
        if (sub === 'analisar') {
          const plataformas = o.plataforma ? [o.plataforma as Platform] : undefined;
          const r = await runCodeMapping(ctx, { caminho: o.caminho, plataformas, autor: 'CLI' });
          console.log(`${r.telas.length} telas, ${r.arestas.length} navegações, ${r.arquivosDart} arquivos Dart${r.commit ? `, commit ${r.commit.slice(0, 8)}` : ''} (sem IA)`);
          for (const c of r.conciliacao) {
            console.log(`${c.plataforma}: ${c.cobertura.confirmadas}/${c.cobertura.telasCodigo} telas do código vistas no device (${c.cobertura.percentual}%), ${c.cobertura.soCodigo} só no código, ${c.cobertura.soDevice} só no device`);
            for (const cam of c.caminhos) console.log(`  caminho para ${cam.nome}: ${cam.passos.map((p) => (p.tocar ? `${p.tela} → "${p.tocar}"` : p.tela)).join(' › ')}`);
          }
          if (r.segredos.length) console.log(`ATENÇÃO: ${r.segredos.length} possível(is) segredo(s): ${r.segredos.map((x) => `${x.arquivo}:${x.linha} (${x.tipo})`).join(', ')}`);
          console.log(`identificadores estáveis: ${r.identificacao.percentual}% (${r.identificacao.comIdentificador}/${r.identificacao.interativos}); ${r.telasAtualizadasNoMapa} telas do mapa aprenderam com o código`);
        } else if (sub === 'diff') {
          if (!o.base || !o.head) throw new Error('Use: codigo diff --base <ref> --head <ref> [--caminho <checkout>]');
          const { diff, comentario } = await runCodeDiff(o.caminho ?? '.', o.base, o.head, o['pasta-app'] ?? ctx.config.codigo?.pastaApp ?? '');
          out(comentario + '\n');
          if (o.pr) {
            const az = prTarget(ctx.config.azureBoards, process.env);
            if (!az) throw new Error('Para comentar no PR, rode no pipeline com System.AccessToken ou configure Azure Boards (organização, projeto e PAT) no painel');
            const repo = o.repositorio ?? process.env.BUILD_REPOSITORY_NAME;
            if (!repo) throw new Error('Informe --repositorio');
            await commentOnPullRequest(az, repo, Number(o.pr), comentario);
            console.error(`comentário publicado no PR ${o.pr}`);
          }
          process.exitCode = 0;
          void diff;
        } else if (sub === 'lint') {
          const { analyzeFlutter } = await import('./code/flutter.js');
          const a = analyzeFlutter(o.caminho ?? (ctx.config.codigo?.tipo === 'local' ? ctx.config.codigo.caminho! : '.'));
          for (const l of a.lint) console.log(`${l.arquivo}:${l.linha}  ${l.tela}  ${l.widget}${l.rotulo ? ` "${l.rotulo}"` : ''}  ${l.motivo}`);
          console.log(`identificadores estáveis: ${a.identificacao.percentual}% (${a.identificacao.comIdentificador}/${a.identificacao.interativos})`);
          const min = Number(o.minimo ?? 0);
          if (min && a.identificacao.percentual < min) { console.error(`abaixo do mínimo de ${min}%`); process.exitCode = 1; }
        } else throw new Error('Use: codigo analisar | codigo diff | codigo lint');
        break;
      }
      case 'manutencao': {
        console.log(JSON.stringify(await runMaintenance(ctx)));
        break;
      }
      case 'ambiente': {
        const s = await ctx.session(needAlvo());
        await s.observe();
        console.log(`ok: ${needAlvo()} é homologação`);
        break;
      }
      default:
        console.log(HELP);
        process.exitCode = 2;
    }
  } catch (e) {
    console.error(`erro: ${safeLog((e as Error).message)}`);
    process.exitCode = 1;
  } finally {
    if (cmd !== 'painel') await ctx.close();
  }
}

void main();
