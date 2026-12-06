/**
 * AGT-1711: o mapeamento pelo código no painel (Conhecimento › Código do app).
 * Mostra cobertura código x device por plataforma, telas só no código com o caminho sugerido,
 * testes sugeridos pelas regras do código, segredos encontrados e a lista de identificadores
 * que faltam para o time do app.
 */
export const CODE_JS = String.raw`
/* ---------- código do app (E17) ---------- */
let CODIGO = null;
async function carregarCodigo(){
  try { CODIGO = await api('/api/codigo'); } catch (e){ CODIGO = undefined; }
  renderCodigo();
}
function lerCodigo(btn){
  btn.disabled = true;
  api('/api/codigo/analisar', {method:'POST', body:'{}'}).then(r => { toast(r.id + ' na fila: lendo o código do app.'); recarregar(); })
    .catch(e => toast(e.message)).finally(() => { btn.disabled = false; });
}
const PLAT_NOME = {android:'Android', ios:'iOS', web:'Web'};
function renderCodigo(){
  const box = $('#codigo-app'); if (!box) return;
  const btn = h('button', {class:'btn small', type:'button', text:'Ler o código agora', onclick:(e) => lerCodigo(e.currentTarget)});
  const head = h('h2', null, 'Código do app', h('span', {class:'more'}, btn));
  if (CODIGO === undefined){ box.replaceChildren(head, h('p', {class:'hint', text:'Não consegui ler o relatório do código.'})); return; }
  if (!CODIGO){ box.replaceChildren(head, h('p', {class:'empty', text:'O código do app ainda não foi lido. Configure o repositório em Configurações › Código do app e clique em Ler o código agora.'})); return; }
  const c = JSON.parse(JSON.stringify(CODIGO).replace(/<x>/g, '…')); // trecho dinâmico do texto
  const quando = new Date(c.analisadoEm).toLocaleString('pt-BR', {day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit'});
  const resumo = h('p', {class:'hint', style:'margin-top:-6px'}, c.telas.length + ' telas e ' + c.arestas.length + ' navegações lidas de ' + c.arquivosDart + ' arquivos Dart, em ' + quando + (c.commit ? ', commit ' + c.commit.slice(0, 8) : '') + (c.branch ? ' (' + c.branch + ')' : '') + '. ' + (c.flavors.length ? 'Flavors: ' + c.flavors.join(', ') + '. ' : '') + 'Nada do código foi enviado para IA.');
  const tiles = h('div', {class:'grid g3', style:'margin:6px 0 14px'}, ...c.conciliacao.map(r => h('div', {class:'card kpi', style:'padding:14px'},
    h('div', {class:'l', text:PLAT_NOME[r.plataforma] + ': telas do código vistas no device'}),
    h('div', {class:'v', text:r.cobertura.percentual + '%'}),
    h('div', {class:'d', text:r.cobertura.confirmadas + ' de ' + r.cobertura.telasCodigo + ' confirmadas, ' + r.cobertura.soCodigo + ' só no código, ' + r.cobertura.soDevice + ' só no device'}))));
  const blocos = [head, resumo, tiles];
  if (c.segredos.length) blocos.push(h('div', {class:'estimate', style:'background:var(--crit-soft); margin-bottom:14px'},
    h('b', {text: c.segredos.length + ' possível(is) segredo(s) no código. '}), 'O agente ignorou esses valores; avise o time do app para tirar do repositório.',
    h('ul', {style:'margin:6px 0 0; padding-left:18px'}, ...c.segredos.slice(0, 8).map(s => h('li', null, s.tipo + ' em ', h('code', {text:s.arquivo + ':' + s.linha}), ' (' + s.trecho + ')')))));
  // telas só no código, com caminho sugerido
  const so = c.conciliacao.flatMap(r => r.telas.filter(t => t.estado === 'so_codigo').map(t => ({...t, plat:r.plataforma, cam:r.caminhos.find(x => x.classe === t.classe)})));
  blocos.push(h('h3', {style:'margin:8px 0 6px; font-size:15px', text:'Telas que estão no código e o agente ainda não alcançou'}));
  blocos.push(so.length ? h('div', {class:'tw'}, h('table', null, h('thead', null, h('tr', null, h('th', {text:'Tela'}), h('th', {text:'Plataforma'}), h('th', {text:'Rota'}), h('th', {text:'Caminho sugerido'}), h('th', {text:'Arquivo'}))),
      h('tbody', null, ...so.map(t => h('tr', null, h('td', null, h('b', {text:t.nome})), h('td', {text:PLAT_NOME[t.plat]}), h('td', null, t.rotas.length ? h('code', {text:t.rotas.join(', ')}) : '—'),
        h('td', {text: t.cam ? t.cam.passos.map(p => p.tocar ? p.tela + ' → tocar "' + p.tocar + '"' : p.tela).join(' › ') : 'sem caminho a partir de uma tela conhecida'}), h('td', null, h('code', {text:t.arquivo})))))))
    : h('p', {class:'hint', text:'Nenhuma: todas as telas do código já foram vistas no device.'}));
  const sd = c.conciliacao.flatMap(r => r.soDevice.map(s => PLAT_NOME[r.plataforma] + ': ' + s.nome));
  if (sd.length) blocos.push(h('p', {class:'hint', style:'margin-top:8px', text:'Vistas no device e não achadas no código: ' + sd.join(', ') + '. Podem ser telas nativas, webviews ou telas com título dinâmico.'}));
  // testes sugeridos
  const testes = [...new Map(c.conciliacao.flatMap(r => r.testesSugeridos).map(t => [t.objetivo, t])).values()];
  if (testes.length){
    blocos.push(h('h3', {style:'margin:16px 0 6px; font-size:15px', text:'Testes sugeridos pelas regras do código'}));
    blocos.push(h('div', null, ...testes.slice(0, 12).map(t => h('div', {class:'live-item'},
      h('div', null, h('div', {class:'t', style:'font-weight:600', text:t.objetivo}), h('div', {class:'m', text:t.motivo})),
      h('div', null, h('button', {class:'btn small', type:'button', text:'Pedir este teste', onclick:() => { location.hash = 'solicitar'; setTimeout(() => { const o = $('#obj'); if (o){ o.value = t.objetivo; o.focus(); } }, 60); }}))))));
  }
  // identificadores para o time do app
  const id = c.identificacao;
  blocos.push(h('h3', {style:'margin:16px 0 6px; font-size:15px', text:'Identificadores para o time do app'}));
  blocos.push(h('p', {class:'hint', text:id.comIdentificador + ' de ' + id.interativos + ' botões e campos têm Key ou Semantics(identifier) estável (' + id.percentual + '%). Sem identificador, o agente depende do texto, que muda com tradução e copy.'}));
  blocos.push(h('div', {class:'meter', style:'margin:-2px 0 10px'}, h('i', {style:'width:' + id.percentual + '%'})));
  if (c.lint.length){
    blocos.push(h('div', {class:'tw'}, h('table', null, h('thead', null, h('tr', null, h('th', {text:'Tela'}), h('th', {text:'Widget'}), h('th', {text:'Rótulo'}), h('th', {text:'Onde'}))),
      h('tbody', null, ...c.lint.slice(0, 15).map(l => h('tr', null, h('td', {text:l.tela}), h('td', null, h('code', {text:l.widget})), h('td', {text:l.rotulo || '—'}), h('td', null, h('code', {text:l.arquivo + ':' + l.linha}))))))));
    blocos.push(bar(h('button', {class:'btn small', type:'button', text:'Baixar lista completa (CSV)', onclick:() => {
      const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const linhas = [['tela', 'widget', 'rotulo', 'arquivo', 'linha', 'motivo'].join(';'), ...c.lint.map(l => [l.tela, l.widget, l.rotulo, l.arquivo, l.linha, l.motivo].map(esc).join(';'))];
      const a = h('a', {href: URL.createObjectURL(new Blob(['﻿' + linhas.join('\n')], {type:'text/csv'})), download:'identificadores-faltando.csv'}); document.body.append(a); a.click(); a.remove();
    }})));
  }
  if (c.rotasSemTela.length) blocos.push(h('p', {class:'hint', style:'margin-top:10px', text:'Rotas declaradas sem tela (redirecionamentos ou rotas antigas): ' + c.rotasSemTela.join(', ')}));
  if (c.avisos.length) blocos.push(h('p', {class:'hint', text:c.avisos.join(' ')}));
  box.replaceChildren(...blocos);
}
`;
