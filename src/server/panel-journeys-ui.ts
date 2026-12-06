/**
 * Tela "Jornadas" do painel: cadastrar, editar, excluir, importar, exportar e executar jornadas.
 * Uma jornada agrupa telas (escolhidas a dedo ou por regra) e objetivos de teste em português.
 */
export const JOURNEYS_HTML = `
      <section class="view" id="v-jornadas">
        <div class="topline"><h1>Jornadas</h1><div class="right" style="display:flex; gap:8px; flex-wrap:wrap">
          <button class="btn" type="button" id="j-exportar">Exportar CSV</button>
          <button class="btn" type="button" id="j-importar">Importar</button>
          <button class="btn primary" type="button" id="j-nova">Nova jornada</button>
        </div></div>
        <p class="sub">Cada jornada agrupa telas do app e os objetivos de teste que a exercitam. Mapa, custos e execuções são organizados por jornada.</p>
        <div class="card" id="j-form" style="display:none; margin-bottom:16px"></div>
        <div class="card" id="j-import" style="display:none; margin-bottom:16px"></div>
        <div class="card"><p class="hint" id="j-aviso" style="margin-top:0"></p><div class="tw"><table id="j-tabela"></table></div></div>
      </section>
`;

export const JOURNEYS_JS = String.raw`
/* ---------- jornadas ---------- */
let JOR = null;
const CRIT = {alta:'Alta', media:'Média', baixa:'Baixa'};
function baixar(nome, texto){
  const a = h('a', {href: URL.createObjectURL(new Blob([texto], {type:'text/csv;charset=utf-8'})), download: nome});
  document.body.append(a); a.click(); a.remove();
}
async function carregarJornadas(){
  try { JOR = await api('/api/jornadas'); renderJornadas(); }
  catch (e){ $('#j-tabela').replaceChildren(h('tbody', null, h('tr', null, h('td', {text:'Não consegui carregar as jornadas: ' + e.message})))); }
}
function regraPega(regra){
  if (!regra) return [];
  let re; try { re = new RegExp(regra, 'i'); } catch { return null; }
  return JOR.telas.filter(t => re.test(t.id + ' ' + t.nome));
}
function renderJornadas(){
  const tb = $('#j-tabela');
  $('#j-aviso').textContent = JOR.jornadas.length + ' jornadas, ' + JOR.telas.length + ' telas no mapa' + (JOR.semJornada ? ', ' + JOR.semJornada + ' sem jornada (inclua numa regra ou escolha a dedo).' : ', todas com jornada.');
  if (!JOR.jornadas.length){ tb.replaceChildren(h('tbody', null, h('tr', null, h('td', {class:'hint', text:'Nenhuma jornada. Clique em Nova jornada ou importe um CSV.'})))); return; }
  tb.replaceChildren(
    h('thead', null, h('tr', null, ['Jornada','Criticidade','Telas (Android / iOS / Web)','Objetivos','Execuções (30 dias)','Custo por teste','Último resultado',''].map((x, i) => h('th', {text:x, class: i >= 2 && i <= 5 ? 'n' : null})))),
    h('tbody', null, JOR.jornadas.map(j => h('tr', null,
      h('td', null, h('b', {text:j.nome}), j.descricao ? h('div', {class:'hint', text:j.descricao}) : null, j.dono ? h('div', {class:'hint', text:'Dono: ' + j.dono}) : null),
      h('td', {text: CRIT[j.criticidade] || '–'}),
      h('td', {class:'n', title:'Android / iOS / Web', text: j.stats.telas.total + ' (' + j.stats.telas.android + ' / ' + j.stats.telas.ios + ' / ' + j.stats.telas.web + ')'}),
      h('td', {class:'n', text:String((j.objetivos || []).filter(o => !/^\s*(aguardar|esperar)\b/i.test(o)).length) + ((j.objetivos || []).some(o => /^\s*(aguardar|esperar)\b/i.test(o)) ? ' + espera' : '')}),
      h('td', {class:'n', text:nf(j.stats.execucoes30, 0, 0)}),
      h('td', {class:'n', text: j.stats.execucoes30 ? usd(j.stats.custoPorTeste) : '–'}),
      h('td', {text: j.stats.ultimoStatus ? ({passou:'Passou', falhou:'Falhou', parou_em_seguranca:'Interrompido', erro:'Erro'}[j.stats.ultimoStatus] || j.stats.ultimoStatus) + ' em ' + hhmm(new Date(j.stats.ultimaExecucao)) : 'Sem execução'}),
      h('td', null, h('div', {style:'display:flex; gap:6px; justify-content:flex-end; flex-wrap:wrap'},
        h('button', {class:'btn small', type:'button', text:'Editar', onclick:() => formJornada(j)}),
        h('button', {class:'btn small', type:'button', text:'Executar', onclick:() => executarJornada(j)}),
        h('button', {class:'btn small danger', type:'button', text:'Excluir', onclick:() => excluirJornada(j)})))
    )))
  );
}
async function excluirJornada(j){
  if (!confirm('Excluir a jornada "' + j.nome + '"? As ' + j.stats.telas.total + ' telas dela passam para outra regra ou ficam sem jornada. O histórico de custos continua.')) return;
  try { const r = await api('/api/jornadas/' + encodeURIComponent(j.id), {method:'DELETE'}); toast('Jornada excluída. ' + r.telasReatribuidas + ' telas reatribuídas.'); await carregarJornadas(); recarregar(); }
  catch (e){ toast('Não excluiu: ' + e.message); }
}
function executarJornada(j){
  const box = $('#j-form'); box.style.display = '';
  if (!(j.objetivos || []).length){ box.replaceChildren(h('h2', {text:'Executar ' + j.nome}), h('p', {text:'Esta jornada ainda não tem objetivos de teste. Edite a jornada e escreva um objetivo por linha.'}), h('button', {class:'btn small', type:'button', text:'Fechar', onclick:() => { box.style.display = 'none'; }})); return; }
  const alvo = h('select', null, (ALVOS.length ? ALVOS : [{id:'', plat:''}]).map(a => h('option', {value:a.id, text: a.id ? a.id + ' (' + a.plat + ')' : 'nenhum alvo configurado'})));
  const modo = h('select', null, h('option', {value:'economico', text:'Econômico: mapa e regras'}), h('option', {value:'ia_total', text:'IA total: a IA decide cada passo'}));
  const msg = h('p', {class:'hint'});
  const temEspera = j.objetivos.some(o => /^\s*(aguardar|esperar)\b/i.test(o));
  const umPedido = temEspera || j.encadeada;
  box.replaceChildren(h('h2', {text:'Executar ' + j.nome}), h('p', {class:'hint', text: umPedido ? 'Um pedido só, etapas em ordem.' + (temEspera ? ' Nas esperas a jornada fica Em espera e continua sozinha; em Pedidos dá para retomar antes ou adiar.' : '') : j.objetivos.length + ' objetivos entram na fila, um pedido para cada:'}),
    h(umPedido ? 'ol' : 'ul', null, j.objetivos.map(o => h('li', {text:o, style: /^\s*(aguardar|esperar)\b/i.test(o) ? 'color:var(--ink-2); font-style:italic' : null}))),
    h('div', {class:'filters'}, h('label', null, 'Alvo', alvo), h('label', null, 'Modo', modo)),
    h('div', {style:'display:flex; gap:8px'}, h('button', {class:'btn primary small', type:'button', text:'Colocar na fila', onclick: async () => {
      try { const r = await api('/api/jornadas/' + encodeURIComponent(j.id) + '/executar', {method:'POST', body:JSON.stringify({alvo:alvo.value, modo:modo.value})}); toast(r.pedidos.length + ' pedidos na fila.'); box.style.display = 'none'; recarregar(); }
      catch (e){ msg.textContent = 'Não enviou: ' + e.message; }
    }}), h('button', {class:'btn small', type:'button', text:'Cancelar', onclick:() => { box.style.display = 'none'; }})), msg);
  box.scrollIntoView({behavior:'smooth', block:'start'});
}
function formJornada(j){
  const nova = !j; j = j || {nome:'', telasFixas:[], objetivos:[]};
  const box = $('#j-form'); box.style.display = '';
  const nome = h('input', {type:'text', value:j.nome || '', placeholder:'Pix e pagamentos'});
  const desc = h('input', {type:'text', value:j.descricao || '', placeholder:'Envio de Pix, boletos e comprovantes'});
  const crit = h('select', null, [['', '–'], ['alta','Alta'], ['media','Média'], ['baixa','Baixa']].map(([v, t]) => h('option', {value:v, text:t, selected: (j.criticidade || '') === v ? true : null})));
  const dono = h('input', {type:'text', value:j.dono || '', placeholder:'Squad Pagamentos'});
  const regra = h('input', {type:'text', value:j.telas || '', placeholder:'pix|pagar|boleto|comprovante'});
  const regraInfo = h('div', {class:'hint'});
  const fixas = new Set(j.telasFixas || []);
  const busca = h('input', {type:'search', placeholder:'Buscar tela'});
  const plat = h('select', null, h('option', {value:'', text:'Todas as plataformas'}), h('option', {value:'android', text:'Android'}), h('option', {value:'ios', text:'iOS'}), h('option', {value:'web', text:'Web'}));
  const lista = h('div', {style:'max-height:260px; overflow:auto; border:1px solid var(--rule); border-radius:8px; padding:6px 10px; margin-top:6px'});
  const objs = h('textarea', {rows:'4', style:'width:100%; box-sizing:border-box', placeholder:'Um objetivo por linha, ex.: Fazer Pix de R$ 0,01 para a chave de teste até a confirmação'});
  objs.value = (j.objetivos || []).join('\n');
  const msg = h('p', {class:'hint'});
  // Espera: processo assíncrono que acontece depois (agendamento, lote noturno, compensação)
  const enc = h('input', {type:'checkbox', checked: j.encadeada ? true : null, style:'width:auto'});
  const eTipo = h('select', null, h('option', {value:'duracao', text:'Por um tempo'}), h('option', {value:'horario', text:'Até um horário'}), h('option', {value:'condicao', text:'Até o processamento acontecer'}));
  const eQtd = h('input', {type:'number', min:'1', value:'30', style:'width:90px'});
  const eUn = h('select', null, h('option', {value:'minutos', text:'minutos'}), h('option', {value:'horas', text:'horas'}), h('option', {value:'dias', text:'dias'}));
  const eHora = h('input', {type:'time', value:'22:00'});
  const eUtil = h('input', {type:'checkbox', style:'width:auto'});
  const eVer = h('input', {type:'text', placeholder:'Ver o extrato e verificar que aparece Pix agendado efetivado', style:'min-width:280px; flex:1'});
  const eCada = h('input', {type:'number', min:'1', value:'15', style:'width:80px'}), eAte = h('input', {type:'number', min:'1', value:'6', style:'width:80px'});
  const ePor = h('div', {style:'display:flex; gap:8px; align-items:center; flex-wrap:wrap'}, eQtd, eUn);
  const eHor = h('div', {style:'display:none; gap:8px; align-items:center; flex-wrap:wrap'}, eHora, h('label', {style:'display:flex; gap:6px; align-items:center'}, eUtil, 'no próximo dia útil'));
  const eCond = h('div', {style:'display:none; gap:8px; align-items:center; flex-wrap:wrap'}, eVer, 'verificar a cada', eCada, 'min, por até', eAte, 'horas');
  eTipo.addEventListener('change', () => { ePor.style.display = eTipo.value === 'duracao' ? 'flex' : 'none'; eHor.style.display = eTipo.value === 'horario' ? 'flex' : 'none'; eCond.style.display = eTipo.value === 'condicao' ? 'flex' : 'none'; });
  const textoEspera = () => eTipo.value === 'duracao' ? 'Aguardar ' + eQtd.value + ' ' + eUn.value
    : eTipo.value === 'horario' ? 'Aguardar até ' + eHora.value + (eUtil.checked ? ' do próximo dia útil' : '')
    : 'Aguardar processamento: ' + eVer.value.trim() + ' (a cada ' + eCada.value + ' min, até ' + eAte.value + ' h)';
  const addEspera = h('button', {class:'btn small', type:'button', text:'Inserir espera', onclick:() => {
    if (eTipo.value === 'condicao' && !eVer.value.trim()){ msg.textContent = 'Descreva a verificação que confirma o processamento.'; return; }
    const linhas = objs.value.split('\n'); const pos = objs.value.slice(0, objs.selectionStart).split('\n').length;
    linhas.splice(Math.min(pos, linhas.length), 0, textoEspera());
    objs.value = linhas.filter((x, i) => x.trim() || i < linhas.length - 1).join('\n'); msg.textContent = '';
  }});
  const esperaBox = h('div', {style:'border:1px dashed var(--rule); border-radius:8px; padding:10px; margin-top:8px; display:grid; gap:8px'},
    h('b', {text:'Espera por processo assíncrono'}),
    h('span', {class:'hint', text:'Para o que não acontece na hora: Pix agendado, lote noturno, compensação. A jornada fica Em espera, sem prender device nem gastar IA, e continua sozinha. A espera entra na linha onde está o cursor.'}),
    h('div', {style:'display:flex; gap:8px; align-items:center; flex-wrap:wrap'}, eTipo, ePor, eHor), eCond, h('div', null, addEspera));
  const atualizaRegra = () => {
    const p = regraPega(regra.value.trim());
    const nomes = p ? [...new Set(p.map(t => t.nome))] : [];
    regraInfo.textContent = p === null ? 'Regra inválida.' : regra.value.trim() ? 'A regra pega ' + p.length + (p.length === 1 ? ' tela' : ' telas') + (p.length ? ': ' + nomes.slice(0, 6).join(', ') + (nomes.length > 6 ? '…' : '') : '') + '.' : 'Sem regra: só as telas marcadas abaixo.';
  };
  const desenhaLista = () => {
    const q = busca.value.trim().toLowerCase();
    const ts = JOR.telas.filter(t => (!plat.value || t.plataforma === plat.value) && (!q || t.nome.toLowerCase().includes(q) || t.id.includes(q)));
    lista.replaceChildren(...(ts.length ? ts.map(t => {
      const cb = h('input', {type:'checkbox', checked: fixas.has(t.id) ? true : null, style:'width:auto'});
      cb.addEventListener('change', () => { cb.checked ? fixas.add(t.id) : fixas.delete(t.id); });
      return h('label', {style:'display:flex; gap:8px; align-items:center; padding:3px 0; font-size:14px'}, cb, h('span', {text:t.nome}), h('span', {class:'hint', text:t.plataforma + (t.jornada && t.jornada !== j.nome ? ' · hoje em ' + t.jornada : '')}));
    }) : [h('p', {class:'hint', text:'Nenhuma tela encontrada.'})]));
  };
  regra.addEventListener('input', atualizaRegra); busca.addEventListener('input', desenhaLista); plat.addEventListener('change', desenhaLista);
  const campo = (rot, el, dica) => h('label', {style:'display:grid; gap:4px; font-size:13px; color:var(--ink-2); margin-bottom:10px'}, rot, el, dica ? h('span', {class:'hint', text:dica}) : null);
  box.replaceChildren(h('h2', {text: nova ? 'Nova jornada' : 'Editar ' + j.nome}),
    h('div', {class:'grid g2'}, campo('Nome', nome), campo('Descrição', desc), campo('Criticidade', crit), campo('Dono', dono, 'Squad ou pessoa responsável.')),
    campo('Regra das telas', regra, 'Palavras do nome ou do id da tela, separadas por | (barra vertical). Vale para telas novas que o agente encontrar.'), regraInfo,
    h('h4', {style:'margin:14px 0 2px', text:'Telas escolhidas a dedo'}), h('p', {class:'hint', style:'margin:0', text:'Marcadas aqui entram na jornada mesmo que a regra não pegue, e têm prioridade sobre outras jornadas.'}),
    h('div', {style:'display:flex; gap:8px; margin-top:8px'}, busca, plat), lista,
    h('h4', {style:'margin:14px 0 4px', text:'Objetivos de teste'}), objs,
    h('span', {class:'hint', text:'Um por linha, na ordem. Linhas que começam com "Aguardar" são esperas.'}), esperaBox,
    h('label', {style:'display:flex; gap:8px; align-items:center; margin-top:10px; font-size:14px'}, enc, 'Rodar em ordem como um pedido só (uma etapa depende da anterior). Fica ligado sozinho quando há espera.'),
    h('div', {style:'display:flex; gap:8px; margin-top:12px'},
      h('button', {class:'btn primary small', type:'button', text:'Salvar', onclick: async () => {
        const corpo = {nome:nome.value.trim(), descricao:desc.value.trim(), criticidade:crit.value || undefined, dono:dono.value.trim(), telas:regra.value.trim(), telasFixas:[...fixas], objetivos:objs.value.split('\n').map(x => x.trim()).filter(Boolean), encadeada: enc.checked || undefined};
        try {
          const r = nova ? await api('/api/jornadas', {method:'POST', body:JSON.stringify(corpo)}) : await api('/api/jornadas/' + encodeURIComponent(j.id), {method:'PUT', body:JSON.stringify(corpo)});
          toast((nova ? 'Jornada criada. ' : 'Jornada salva. ') + r.telasReatribuidas + ' telas reatribuídas.' + (r.historicoRenomeado ? ' Histórico renomeado em ' + r.historicoRenomeado + ' registros.' : ''));
          box.style.display = 'none'; await carregarJornadas(); recarregar();
        } catch (e){ msg.textContent = 'Não salvou: ' + e.message; }
      }}),
      h('button', {class:'btn small', type:'button', text:'Cancelar', onclick:() => { box.style.display = 'none'; }})), msg);
  atualizaRegra(); desenhaLista();
  box.scrollIntoView({behavior:'smooth', block:'start'});
}
function importarJornadas(){
  const box = $('#j-import'); box.style.display = '';
  const arq = h('input', {type:'file', accept:'.csv,.json,.yaml,.yml,text/csv'});
  const txt = h('textarea', {rows:'6', style:'width:100%; box-sizing:border-box; font-family:ui-monospace,monospace; font-size:13px', placeholder:'nome;descricao;criticidade;dono;regra_telas;telas_fixas;objetivos\nPix e pagamentos;Envio de Pix e boletos;alta;Squad Pagamentos;pix|boleto|comprovante;;Fazer Pix de R$ 0,01 até a confirmação'});
  const modo = h('select', null, h('option', {value:'mesclar', text:'Mesclar: atualiza pelo nome e mantém as outras'}), h('option', {value:'substituir', text:'Substituir: a lista importada vira a lista inteira'}));
  const res = h('div', {class:'hint', style:'white-space:pre-wrap; margin-top:8px'});
  arq.addEventListener('change', async () => { if (arq.files[0]) txt.value = await arq.files[0].text(); });
  const enviar = async (simular) => {
    if (!txt.value.trim()){ res.textContent = 'Escolha um arquivo ou cole o conteúdo.'; return; }
    try {
      const r = await api('/api/jornadas/importar?modo=' + modo.value + (simular ? '&simular=1' : ''), {method:'POST', headers:{'content-type':'text/plain'}, body:txt.value});
      const linhas = ['Arquivo ' + r.formato.toUpperCase() + ' com ' + r.lidas + ' jornadas.'];
      if (r.novas.length) linhas.push('Novas: ' + r.novas.join(', '));
      if (r.atualizadas.length) linhas.push('Atualizadas: ' + r.atualizadas.join(', '));
      if (r.removidas.length) linhas.push('Removidas: ' + r.removidas.join(', '));
      if (!r.novas.length && !r.atualizadas.length && !r.removidas.length) linhas.push('Nada muda.');
      if (r.erro) linhas.push('Erro: ' + r.erro);
      res.textContent = (simular ? 'Simulação, nada foi gravado.\n' : 'Importado.\n') + linhas.join('\n');
      if (!simular){ toast('Jornadas importadas. ' + r.telasReatribuidas + ' telas reatribuídas.'); await carregarJornadas(); recarregar(); }
    } catch (e){ res.textContent = 'Recusado: ' + e.message; }
  };
  box.replaceChildren(h('h2', {text:'Importar jornadas'}), h('p', {class:'hint', style:'margin-top:-6px', text:'CSV (separado por ; ou ,), JSON ou YAML. Telas e objetivos separados por | (barra vertical).'}),
    h('div', {class:'filters'}, h('label', null, 'Arquivo', arq), h('label', null, 'Como importar', modo)), txt,
    h('div', {style:'display:flex; gap:8px; margin-top:10px; flex-wrap:wrap'},
      h('button', {class:'btn small', type:'button', text:'Simular', onclick:() => enviar(true)}),
      h('button', {class:'btn primary small', type:'button', text:'Importar', onclick:() => enviar(false)}),
      h('button', {class:'btn small', type:'button', text:'Baixar modelo', onclick:() => baixar('modelo-jornadas.csv', '﻿nome;descricao;criticidade;dono;regra_telas;telas_fixas;objetivos\nPix e pagamentos;Envio de Pix, boletos e comprovantes;alta;Squad Pagamentos;pix|pagar|boleto|comprovante;;Fazer Pix de R$ 0,01 para a chave de teste até a confirmação|Pagar boleto de teste até a confirmação\nCartões;Consulta de cartões e faturas;media;Squad Cartões;cart|fatura;;Abrir a fatura do cartão\n')}),
      h('button', {class:'btn small', type:'button', text:'Fechar', onclick:() => { box.style.display = 'none'; }})), res);
  box.scrollIntoView({behavior:'smooth', block:'start'});
}
$('#j-nova').addEventListener('click', () => formJornada(null));
$('#j-importar').addEventListener('click', importarJornadas);
$('#j-exportar').addEventListener('click', async () => { try { baixar('jornadas.csv', await api('/api/jornadas/exportar')); } catch (e){ toast('Não exportou: ' + e.message); } });
window.addEventListener('hashchange', () => { if (current() === 'jornadas') carregarJornadas(); });
`;
