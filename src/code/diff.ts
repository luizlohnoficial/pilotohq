import type { CodeAnalysis, CodeScreen } from './flutter.js';
import { sampleValues } from './reconcile.js';

/**
 * AGT-1709: o que mudou entre dois commits, em telas. Compara a análise de antes com a de depois
 * (não só a lista de arquivos): pega tela nova, tela removida, rota trocada, botão novo, texto
 * alterado no .arb e navegação nova, mesmo quando a mudança está num arquivo de rotas ou de l10n.
 */
export interface ScreenChange { classe: string; nome: string; mudancas: string[] }
export interface CodeDiff {
  arquivos: string[];
  novas: { classe: string; nome: string; rotas: string[] }[];
  removidas: { classe: string; nome: string }[];
  alteradas: ScreenChange[];
  /** Classes a remapear no device: novas + alteradas. */
  remapear: string[];
  testesSugeridos: string[];
}

const label = (e: CodeScreen['elementos'][number]) => `${e.tipo === 'campo' ? 'campo' : e.tipo === 'texto' ? 'texto' : 'botão'} "${e.rotulo ?? e.chave ?? e.widget}"`;

export function diffAnalyses(antes: CodeAnalysis, depois: CodeAnalysis, arquivos: string[] = []): CodeDiff {
  const a = new Map(antes.telas.map((t) => [t.classe, t]));
  const d = new Map(depois.telas.map((t) => [t.classe, t]));
  const novas = depois.telas.filter((t) => !a.has(t.classe)).map((t) => ({ classe: t.classe, nome: t.nome, rotas: t.rotas }));
  const removidas = antes.telas.filter((t) => !d.has(t.classe)).map((t) => ({ classe: t.classe, nome: t.nome }));
  const alteradas: ScreenChange[] = [];
  for (const [cls, depoisT] of d) {
    const antesT = a.get(cls);
    if (!antesT) continue;
    const m: string[] = [];
    if ((antesT.titulo ?? '') !== (depoisT.titulo ?? '')) m.push(`título: "${antesT.titulo ?? '—'}" → "${depoisT.titulo ?? '—'}"`);
    const rotasA = antesT.rotas.join(','), rotasD = depoisT.rotas.join(',');
    if (rotasA !== rotasD) m.push(`rota: ${rotasA || '—'} → ${rotasD || '—'}`);
    const sig = (e: CodeScreen['elementos'][number]) => `${e.tipo}|${e.chave ?? ''}|${e.identificador ?? ''}|${e.rotulo ?? ''}`;
    const ea = new Map(antesT.elementos.map((e) => [sig(e), e])), ed = new Map(depoisT.elementos.map((e) => [sig(e), e]));
    for (const [k, e] of ed) if (!ea.has(k)) m.push(`novo ${label(e)}`);
    for (const [k, e] of ea) if (!ed.has(k)) m.push(`removido ${label(e)}`);
    for (const [k, e] of ed) { const o = ea.get(k); if (o && JSON.stringify(o.regras ?? null) !== JSON.stringify(e.regras ?? null)) m.push(`regras do ${label(e)} mudaram`); }
    const ta = new Set(antesT.textos), td = new Set(depoisT.textos);
    const txtNovos = [...td].filter((x) => !ta.has(x)), txtRem = [...ta].filter((x) => !td.has(x));
    if (txtNovos.length || txtRem.length) m.push(`textos: ${[...txtNovos.map((x) => `+"${x}"`), ...txtRem.map((x) => `-"${x}"`)].slice(0, 6).join(', ')}`);
    const outA = new Set(antes.arestas.filter((e) => e.de === cls).map((e) => `${e.para}|${e.gatilho ?? ''}`));
    for (const e of depois.arestas.filter((x) => x.de === cls)) if (!outA.has(`${e.para}|${e.gatilho ?? ''}`)) m.push(`nova navegação para ${d.get(e.para)?.nome ?? e.para}${e.gatilho ? ` pelo "${e.gatilho}"` : ''}`);
    if (antesT.plataformas.join() !== depoisT.plataformas.join()) m.push(`plataformas: ${antesT.plataformas.join('/')} → ${depoisT.plataformas.join('/')}`);
    if (m.length) alteradas.push({ classe: cls, nome: depoisT.nome, mudancas: m });
  }
  const testesSugeridos: string[] = [];
  for (const n of novas) testesSugeridos.push(`Abrir a tela ${n.nome} e verificar que aparece "${n.nome}"`);
  for (const ch of alteradas) {
    const t = d.get(ch.classe)!;
    testesSugeridos.push(`Abrir a tela ${t.nome} e verificar que aparece "${(t.titulo ?? t.nome).replace(/<x>/g, '').trim()}"`);
    for (const e of t.elementos) if (e.editavel && e.regras?.mensagens.length && ch.mudancas.some((x) => x.includes(e.rotulo ?? '§'))) {
      const inv = sampleValues(e.regras).invalido;
      testesSugeridos.push(`Na tela ${t.nome}, preencher ${e.rotulo} com "${inv ?? ''}", continuar e verificar que aparece "${e.regras.mensagens[0]}"`);
    }
  }
  return { arquivos, novas, removidas, alteradas, remapear: [...novas.map((n) => n.classe), ...alteradas.map((c) => c.classe)], testesSugeridos: [...new Set(testesSugeridos)] };
}

/** Comentário do PR, em markdown. */
export function prComment(diff: CodeDiff, plataformas = 'Android e iOS'): string {
  if (!diff.novas.length && !diff.removidas.length && !diff.alteradas.length)
    return `**PilotHQ**: nenhuma tela do app mudou neste PR (${diff.arquivos.length} arquivo(s) alterado(s)). O mapa segue válido.`;
  const linhas = [`**PilotHQ**: telas afetadas neste PR (${plataformas})`, ''];
  if (diff.novas.length) linhas.push('**Novas**', ...diff.novas.map((n) => `- ${n.nome} (\`${n.classe}\`${n.rotas.length ? `, ${n.rotas.join(', ')}` : ''})`), '');
  if (diff.alteradas.length) linhas.push('**Alteradas**', ...diff.alteradas.map((c) => `- ${c.nome}: ${c.mudancas.slice(0, 5).join('; ')}${c.mudancas.length > 5 ? '; …' : ''}`), '');
  if (diff.removidas.length) linhas.push('**Removidas**', ...diff.removidas.map((r) => `- ${r.nome} (\`${r.classe}\`)`), '');
  if (diff.testesSugeridos.length) linhas.push('**Testes sugeridos**', ...diff.testesSugeridos.slice(0, 10).map((t) => `- ${t}`), '');
  linhas.push(`O agente vai remapear ${diff.remapear.length} tela(s) no próximo build de homologação.`);
  return linhas.join('\n');
}
