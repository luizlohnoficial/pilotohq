/**
 * Camada de usabilidade do painel: o que deixa o uso diário mais rápido, sem mudar as telas.
 *  - Busca e comandos (Ctrl+K ou /): telas do painel, execuções, falhas, telas do mapa, jornadas e ações.
 *  - Atalhos de teclado (g v, g e, n, ?) e linhas de tabela acessíveis pelo teclado.
 *  - Tabelas ordenáveis pelo cabeçalho, filtros com contagem e "Limpar filtros".
 *  - Indicadores clicáveis que levam à lista já filtrada; números com contagem na primeira abertura.
 *  - Solicitar: sugestões de objetivo com um toque e Ctrl+Enter para enviar.
 *  - Mapa: zoom, arrastar e "Ajustar à tela".
 *  - Celular: menu lateral em gaveta com título da seção.
 * Tudo roda dentro do script do painel (usa RUNS, FAILS, SCREENS, openRun…); nada depende de rede.
 */

export const UX_CSS = String.raw`
/* gaveta de detalhes fechada não deixa sombra na borda */
.drawer:not(.open){visibility:hidden; box-shadow:none; transition:transform .25s, visibility 0s .25s}
/* busca na barra lateral */
.ux-busca{display:flex; align-items:center; gap:8px; width:100%; white-space:nowrap; margin:4px 0 12px; padding:9px 12px; border:1px solid var(--rule-strong); border-radius:10px; background:var(--plane); color:var(--ink-2); font:inherit; font-size:14px; cursor:pointer; text-align:left}
.ux-busca:hover{border-color:var(--accent); color:var(--ink)}
.ux-busca kbd{margin-left:auto}
.ux-busca kbd, .ux-modal kbd{white-space:nowrap; font:600 11.5px/1 var(--font); border:1px solid var(--rule); border-bottom-width:2px; border-radius:5px; padding:3px 6px; background:var(--surface); color:var(--ink-2)}
/* paleta de comandos */
.ux-fundo{position:fixed; inset:0; background:rgba(10,20,22,.36); z-index:80; display:none; align-items:flex-start; justify-content:center; padding:10vh 16px 16px}
.ux-fundo.aberto{display:flex}
.ux-modal{width:min(640px,100%); background:var(--surface); border:1px solid var(--rule); border-radius:14px; box-shadow:0 24px 60px rgba(0,0,0,.22); overflow:hidden; display:flex; flex-direction:column; max-height:76vh}
.ux-modal input{border:0; border-bottom:1px solid var(--rule); padding:16px 18px; font:inherit; font-size:17px; background:transparent; color:var(--ink); outline:none}
.ux-lista{overflow-y:auto; padding:6px}
.ux-grupo{font-size:12px; font-weight:700; color:var(--ink-2); padding:10px 12px 4px}
.ux-item{display:flex; align-items:center; gap:10px; padding:9px 12px; border-radius:8px; cursor:pointer; font-size:14.5px}
.ux-item .ux-sub{color:var(--ink-2); font-size:13px; margin-left:auto; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:45%}
.ux-item.sel{background:var(--accent-soft)}
.ux-item mark{background:transparent; color:var(--link); font-weight:700}
.ux-vazio{padding:18px; color:var(--ink-2); font-size:14px}
.ux-rodape{display:flex; gap:14px; flex-wrap:wrap; padding:9px 14px; border-top:1px solid var(--rule-2); font-size:12.5px; color:var(--ink-2)}
.ux-ajuda dl{display:grid; grid-template-columns:auto 1fr; gap:10px 16px; margin:0; padding:18px}
.ux-ajuda dt{display:flex; gap:4px}
.ux-ajuda dd{margin:0; font-size:14px}
.ux-ajuda h3{margin:0; padding:16px 18px 0; font-size:1.05rem}
/* tabelas ordenáveis */
th.ux-ord{cursor:pointer; user-select:none}
th.ux-ord:hover{color:var(--link)}
th.ux-ord::after{content:"↕"; opacity:.28; margin-left:5px; font-size:.85em}
th.ux-ord[aria-sort="ascending"]::after{content:"↑"; opacity:1; color:var(--link)}
th.ux-ord[aria-sort="descending"]::after{content:"↓"; opacity:1; color:var(--link)}
tr.click:focus-visible{outline:2px solid var(--focus); outline-offset:-2px}
/* filtros: contagem e limpar */
.ux-filtro-info{display:flex; align-items:end; gap:10px; font-size:13.5px; color:var(--ink-2); padding-bottom:9px}
.ux-filtro-info button{border:0; background:none; color:var(--link); font:inherit; font-weight:700; cursor:pointer; padding:0; text-decoration:underline; text-underline-offset:3px}
/* indicadores clicáveis */
.card.kpi.ux-link{cursor:pointer; position:relative; transition:border-color .15s, transform .15s}
.card.kpi.ux-link:hover{border-color:var(--accent); transform:translateY(-1px)}
.card.kpi.ux-link:focus-visible{outline:2px solid var(--focus); outline-offset:2px}
.card.kpi .ux-ir{position:absolute; right:16px; top:14px; font-size:12.5px; color:var(--link); font-weight:700; opacity:0; transition:opacity .15s}
.card.kpi.ux-link:hover .ux-ir, .card.kpi.ux-link:focus-visible .ux-ir{opacity:1}
/* atualizado agora */
.ux-ao-vivo{display:inline-flex; align-items:center; gap:7px; font-size:13px; color:var(--ink-2); margin-left:4px}
.ux-ao-vivo i{width:8px; height:8px; border-radius:50%; background:var(--good); box-shadow:0 0 0 0 var(--good); animation:ux-pulso 2s infinite}
.ux-ao-vivo.parado i{background:var(--axis); animation:none}
@keyframes ux-pulso{0%{box-shadow:0 0 0 0 rgba(6,122,80,.45)}70%{box-shadow:0 0 0 7px rgba(6,122,80,0)}100%{box-shadow:0 0 0 0 rgba(6,122,80,0)}}
/* sugestões de objetivo */
.ux-sugestoes{display:flex; gap:6px; flex-wrap:wrap; margin-top:8px}
.ux-sugestoes span{font-size:12.5px; color:var(--ink-2); align-self:center; margin-right:2px}
.ux-chip{border:1px solid var(--rule); background:var(--surface); color:var(--ink); border-radius:999px; padding:5px 11px; font:inherit; font-size:13px; cursor:pointer; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap}
.ux-chip:hover{border-color:var(--accent); background:var(--accent-soft)}
.ux-dica-envio{font-size:12.5px; color:var(--ink-2)}
/* mapa: zoom e arrastar */
.ux-zoom{position:absolute; right:12px; top:12px; display:flex; flex-direction:column; gap:4px; z-index:2}
.ux-zoom button{width:34px; height:34px; border:1px solid var(--rule-strong); background:var(--surface); border-radius:10px; font:700 17px/1 var(--font); color:var(--ink); cursor:pointer}
.ux-zoom button:hover{border-color:var(--accent); color:var(--link)}
.ux-zoom{align-items:flex-end}
.ux-zoom button.ux-ajustar{width:auto; height:30px; padding:0 9px; font-size:12.5px}
#flow.ux-arrastavel{cursor:grab; touch-action:none}
#flow.ux-arrastando{cursor:grabbing}
.ux-zoom-dica{position:absolute; left:14px; top:12px; font-size:12px; color:var(--ink-2); background:var(--surface); padding:3px 8px; border-radius:6px; border:1px solid var(--rule-2)}
/* celular: menu em gaveta */
.ux-topo-cel{display:none}
@media (max-width: 760px){
  .mobile-nav{display:none !important}
  .app > aside{display:block !important; position:fixed; top:0; left:0; bottom:0; width:262px; z-index:60; background:var(--surface); border-right:1px solid var(--rule); transform:translateX(-102%); transition:transform .2s ease; overflow-y:auto; box-shadow:4px 0 24px rgba(0,0,0,.12)}
  body.ux-menu-aberto .app > aside{transform:none}
  .ux-fundo-menu{display:none; position:fixed; inset:0; background:rgba(0,0,0,.28); z-index:55}
  body.ux-menu-aberto .ux-fundo-menu{display:block}
  .ux-topo-cel{display:flex; align-items:center; gap:10px; position:sticky; top:0; z-index:40; background:var(--surface); border-bottom:1px solid var(--rule); padding:10px 14px}
  .ux-topo-cel button{border:1px solid var(--rule); background:var(--surface); color:var(--ink); border-radius:8px; padding:7px 11px; font:inherit; font-weight:700; cursor:pointer}
  .ux-topo-cel b{font-size:15px; flex:1}
  .ux-fundo{padding-top:4vh}
  /* tabelas viram cartões no celular: cada célula com o nome da coluna */
  main table.ux-cartoes thead{display:none}
  main table.ux-cartoes, main table.ux-cartoes tbody, main table.ux-cartoes tr, main table.ux-cartoes td{display:block; width:auto}
  main table.ux-cartoes tr{border:1px solid var(--rule-2); border-radius:10px; padding:8px 12px; margin:0 0 10px}
  main table.ux-cartoes td{border:0; padding:4px 0; text-align:left !important}
  main table.ux-cartoes td[data-rotulo]:not([data-rotulo=""])::before{content:attr(data-rotulo); display:block; font-size:12px; color:var(--ink-2); font-weight:600}
  main table.ux-cartoes td:empty{display:none}
  .ux-zoom-dica{display:none}
}
@media (prefers-reduced-motion: reduce){
  .ux-ao-vivo i{animation:none}
  .card.kpi.ux-link, .app > aside{transition:none}
}
`;

export const UX_HTML = String.raw`
<div class="ux-topo-cel"><button type="button" id="ux-abrir-menu" aria-label="Abrir menu" aria-controls="side">☰ Menu</button><b id="ux-titulo-cel">Visão geral</b><button type="button" id="ux-busca-cel" aria-label="Buscar">Buscar</button></div>
<div class="ux-fundo-menu" id="ux-fundo-menu"></div>
<div class="ux-fundo" id="ux-paleta" role="dialog" aria-modal="true" aria-label="Buscar e executar">
  <div class="ux-modal">
    <input id="ux-q" type="text" autocomplete="off" spellcheck="false" placeholder="Buscar execução, falha, tela, jornada ou ação…" aria-controls="ux-lista">
    <div class="ux-lista" id="ux-lista" role="listbox"></div>
    <div class="ux-rodape"><span><kbd>↑</kbd> <kbd>↓</kbd> escolher</span><span><kbd>Enter</kbd> abrir</span><span><kbd>Esc</kbd> fechar</span><span><kbd>?</kbd> atalhos</span></div>
  </div>
</div>
<div class="ux-fundo" id="ux-ajuda" role="dialog" aria-modal="true" aria-label="Atalhos de teclado">
  <div class="ux-modal ux-ajuda">
    <h3>Atalhos de teclado</h3>
    <dl>
      <dt><kbd>Ctrl</kbd><kbd>K</kbd></dt><dd>Buscar e executar (também <kbd>/</kbd>)</dd>
      <dt><kbd>n</kbd></dt><dd>Nova solicitação ao agente</dd>
      <dt><kbd>g</kbd> <kbd>v</kbd></dt><dd>Visão geral</dd>
      <dt><kbd>g</kbd> <kbd>m</kbd></dt><dd>Mapa de fluxos</dd>
      <dt><kbd>g</kbd> <kbd>j</kbd></dt><dd>Jornadas</dd>
      <dt><kbd>g</kbd> <kbd>e</kbd></dt><dd>Execuções</dd>
      <dt><kbd>g</kbd> <kbd>f</kbd></dt><dd>Falhas</dd>
      <dt><kbd>g</kbd> <kbd>c</kbd></dt><dd>Custos</dd>
      <dt><kbd>Ctrl</kbd><kbd>Enter</kbd></dt><dd>Enviar o pedido (em Solicitar)</dd>
      <dt><kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd></dt><dd>Zoom do mapa e ajustar à tela</dd>
      <dt><kbd>Esc</kbd></dt><dd>Fechar janela ou detalhes</dd>
    </dl>
  </div>
</div>
`;

export const UX_JS = String.raw`
/* ---------- camada de usabilidade ---------- */
const UX = {titulo:{geral:'Visão geral', mapa:'Mapa de fluxos', jornadas:'Jornadas', solicitar:'Solicitar ao agente', execucoes:'Execuções', falhas:'Falhas', conhecimento:'Conhecimento', custos:'Custos', config:'Configurações'}, atualizado:null, contou:false};
const uxSemAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const uxDigitando = e => { const t = e.target; return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)); };
const uxReduzMov = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
function uxIr(view, depois){ if (current() !== view) location.hash = view; if (depois) setTimeout(depois, 60); }
function uxDefinir(sel, valor){ const el = $(sel); if (!el) return; el.value = valor; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); }

/* --- busca e comandos --- */
function uxItens(){
  const it = [];
  VIEWS.forEach(([k, n]) => it.push({g:'Ir para', t:n, sub:'tela do painel', go:() => uxIr(k)}));
  it.push({g:'Ações', t:'Nova solicitação ao agente', sub:'n', go:() => uxIr('solicitar', () => $('#obj') && $('#obj').focus())});
  it.push({g:'Ações', t:'Ver falhas novas', sub:'Falhas', go:() => uxIr('falhas', () => uxDefinir('#ff-sit', 'Nova'))});
  it.push({g:'Ações', t:'Ver execuções que falharam', sub:'Execuções', go:() => uxIr('execucoes', () => uxDefinir('#fx-status', 'Falhou'))});
  if ($('#j-nova')) it.push({g:'Ações', t:'Cadastrar jornada', sub:'Jornadas', go:() => uxIr('jornadas', () => $('#j-nova').click())});
  if ($('#j-importar')) it.push({g:'Ações', t:'Importar jornadas (CSV, JSON ou YAML)', sub:'Jornadas', go:() => uxIr('jornadas', () => $('#j-importar').click())});
  if ($('#c-csv')) it.push({g:'Ações', t:'Baixar custos em CSV', sub:'Custos', go:() => uxIr('custos', () => $('#c-csv').click())});
  it.push({g:'Ações', t:'Mostrar atalhos de teclado', sub:'?', go:uxAjuda});
  (RUNS || []).slice(0, 200).forEach(r => it.push({g:'Execuções', t:r.obj, sub:r.id + ', ' + r.status, go:() => { uxIr('execucoes'); setTimeout(() => openRun(r), 80); }}));
  (FAILS || []).forEach(f => it.push({g:'Falhas', t:f.t, sub:f.tela + ', ' + f.sev, go:() => uxIr('falhas', () => uxDefinir('#ff-sit', ''))}));
  (typeof SCREENS !== 'undefined' ? SCREENS : []).forEach(x => it.push({g:'Telas do mapa', t:(x.full || x.n), sub:x.jornada || 'mapa', go:() => uxIr('mapa', () => selectScreen(x.id))}));
  const jor = (typeof JOR !== 'undefined' && JOR && JOR.jornadas) ? JOR.jornadas.map(j => j.nome) : (typeof JOURNEYS !== 'undefined' ? (JOURNEYS || []).map(j => j.n || j.nome) : []);
  [...new Set(jor)].filter(Boolean).forEach(n => it.push({g:'Jornadas', t:n, sub:'ver custos e execuções', go:() => uxIr('jornadas')}));
  return it;
}
function uxPontua(q, t){
  if (!q) return 1;
  const a = uxSemAcento(t), termos = uxSemAcento(q).split(/\s+/).filter(Boolean);
  let p = 0;
  for (const x of termos){ const i = a.indexOf(x); if (i < 0) return 0; p += i === 0 ? 3 : /\s/.test(a[i - 1] || ' ') ? 2 : 1; }
  return p;
}
function uxRealce(t, q){
  const out = h('span'); const termos = uxSemAcento(q).split(/\s+/).filter(Boolean);
  if (!termos.length){ out.textContent = t; return out; }
  const a = uxSemAcento(t); const marcas = new Array(t.length).fill(false);
  termos.forEach(x => { const i = a.indexOf(x); if (i >= 0) for (let k = i; k < i + x.length; k++) marcas[k] = true; });
  let buf = '', m = false;
  const flush = () => { if (!buf) return; out.append(m ? h('mark', {text:buf}) : document.createTextNode(buf)); buf = ''; };
  for (let k = 0; k < t.length; k++){ if (marcas[k] !== m){ flush(); m = marcas[k]; } buf += t[k]; }
  flush(); return out;
}
let uxSel = 0, uxRes = [];
function uxDesenha(){
  const q = $('#ux-q').value.trim(), lista = $('#ux-lista');
  const todos = uxItens().map(x => ({...x, p: uxPontua(q, x.t + ' ' + (x.sub || ''))})).filter(x => x.p > 0);
  if (q) todos.sort((a, b) => b.p - a.p);
  const porGrupo = {}; todos.forEach(x => { (porGrupo[x.g] = porGrupo[x.g] || []).push(x); });
  const ordem = q ? Object.keys(porGrupo) : ['Ações', 'Ir para', 'Execuções'];
  uxRes = []; lista.replaceChildren();
  ordem.forEach(g => { const xs = (porGrupo[g] || []).slice(0, q ? 6 : (g === 'Execuções' ? 5 : 10)); if (!xs.length) return; lista.append(h('div', {class:'ux-grupo', text:g})); xs.forEach(x => { const i = uxRes.length; uxRes.push(x); lista.append(h('div', {class:'ux-item' + (i === uxSel ? ' sel' : ''), role:'option', 'aria-selected': i === uxSel ? 'true' : 'false', id:'ux-op-' + i, onmousemove:() => { if (uxSel !== i){ uxSel = i; uxMarca(); } }, onclick:() => uxEscolhe(i)}, uxRealce(x.t, q), x.sub ? h('span', {class:'ux-sub', text:x.sub}) : null)); }); });
  if (!uxRes.length) lista.append(h('div', {class:'ux-vazio', text:'Nada encontrado para "' + q + '". Tente outra palavra.'}));
  $('#ux-q').setAttribute('aria-activedescendant', uxRes.length ? 'ux-op-' + uxSel : '');
}
function uxMarca(){ $$('#ux-lista .ux-item').forEach((el, i) => { el.classList.toggle('sel', i === uxSel); el.setAttribute('aria-selected', i === uxSel ? 'true' : 'false'); }); const s = $('#ux-op-' + uxSel); if (s) s.scrollIntoView({block:'nearest'}); $('#ux-q').setAttribute('aria-activedescendant', 'ux-op-' + uxSel); }
function uxEscolhe(i){ const x = uxRes[i]; if (!x) return; uxFecha(); x.go(); }
let uxFoco = null;
function uxAbre(){ uxFoco = document.activeElement; $('#ux-ajuda').classList.remove('aberto'); $('#ux-paleta').classList.add('aberto'); $('#ux-q').value = ''; uxSel = 0; uxDesenha(); $('#ux-q').focus(); }
function uxFecha(){ $('#ux-paleta').classList.remove('aberto'); $('#ux-ajuda').classList.remove('aberto'); if (uxFoco && uxFoco.focus) uxFoco.focus(); }
function uxAjuda(){ uxFoco = document.activeElement; $('#ux-paleta').classList.remove('aberto'); $('#ux-ajuda').classList.add('aberto'); }

/* --- atalhos --- */
let uxG = 0;
document.addEventListener('keydown', e => {
  const aberto = $('#ux-paleta').classList.contains('aberto');
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k'){ e.preventDefault(); aberto ? uxFecha() : uxAbre(); return; }
  if (aberto){
    if (e.key === 'Escape'){ e.preventDefault(); uxFecha(); }
    else if (e.key === 'ArrowDown'){ e.preventDefault(); uxSel = Math.min(uxSel + 1, uxRes.length - 1); uxMarca(); }
    else if (e.key === 'ArrowUp'){ e.preventDefault(); uxSel = Math.max(uxSel - 1, 0); uxMarca(); }
    else if (e.key === 'Enter'){ e.preventDefault(); uxEscolhe(uxSel); }
    return;
  }
  if ($('#ux-ajuda').classList.contains('aberto') && e.key === 'Escape'){ uxFecha(); return; }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target && e.target.id === 'obj'){ e.preventDefault(); const f = $('#req-form'); if (f) f.requestSubmit ? f.requestSubmit() : f.submit(); return; }
  if (uxDigitando(e) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '/'){ e.preventDefault(); uxAbre(); return; }
  if (e.key === '?'){ e.preventDefault(); uxAjuda(); return; }
  if (Date.now() - uxG < 1200){
    const ir = {v:'geral', m:'mapa', j:'jornadas', s:'solicitar', e:'execucoes', f:'falhas', c:'custos', k:'conhecimento', o:'config'}[e.key];
    uxG = 0; if (ir){ e.preventDefault(); uxIr(ir); } return;
  }
  if (e.key === 'g'){ uxG = Date.now(); return; }
  if (e.key === 'n'){ e.preventDefault(); uxIr('solicitar', () => $('#obj') && $('#obj').focus()); return; }
  if (current() === 'mapa'){ if (e.key === '+' || e.key === '='){ uxZoom(0.8); } else if (e.key === '-'){ uxZoom(1.25); } else if (e.key === '0'){ uxAjusta(); } }
});
$('#ux-q').addEventListener('input', () => { uxSel = 0; uxDesenha(); });
$$('.ux-fundo').forEach(f => f.addEventListener('click', e => { if (e.target === f) uxFecha(); }));

/* --- tabelas ordenáveis --- */
const uxOrdem = new WeakMap();
function uxValor(td){
  const t = (td ? td.textContent : '').trim();
  const data = t.match(/^(\d{2})\/(\d{2})(?:\/(\d{2,4}))?,?\s+(\d{2}):(\d{2})/);
  if (data) return ((+(data[3] || 2026)) * 1e8) + (+data[2]) * 1e6 + (+data[1]) * 1e4 + (+data[4]) * 100 + (+data[5]);
  const sev = {Alta:3, 'Média':2, Baixa:1}[t]; if (sev) return sev;
  const n = t.replace(/US\$|R\$|%|\s(s|min|ms)$/g, '').replace(/\./g, '').replace(',', '.').trim();
  if (n && /^[-+]?\d+(\.\d+)?$/.test(n)) return parseFloat(n);
  return uxSemAcento(t);
}
function uxOrdena(tb, col, dir){
  const linhas = Array.from(tb.rows).filter(r => r.cells.length > col && !r.querySelector('td[colspan]'));
  if (linhas.length < 2) return;
  const antes = linhas.slice();
  linhas.sort((a, b) => { const x = uxValor(a.cells[col]), y = uxValor(b.cells[col]); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
  // já está na ordem: não mexe (evita o observador disparar de novo)
  if (linhas.every((r, i) => r === antes[i])) return;
  linhas.forEach(r => tb.append(r));
}
function uxPreparaTabelas(){
  $$('main table').forEach(tab => {
    if (tab.__ux) return;
    tab.__ux = true;
    // a tabela é redesenhada a cada atualização: reaplica ordem, rótulos e teclado (ordenar de novo na mesma ordem não mexe no DOM)
    let agendado = false;
    new MutationObserver(() => { if (agendado) return; agendado = true; requestAnimationFrame(() => { agendado = false; uxCabecalhos(); const tb = tab.tBodies[0]; if (!tb) return; const o = uxOrdem.get(tab); if (o) uxOrdena(tb, o.col, o.dir); uxLinhasTeclado(tb); uxContagens(); }); }).observe(tab, {childList:true, subtree:true});
    if (tab.tBodies[0]) uxLinhasTeclado(tab.tBodies[0]);
  });
  uxCabecalhos();
}
function uxCabecalhos(){
  $$('main thead th').forEach((th, _, all) => {
    if (th.__ux || !th.textContent.trim()) return;
    th.__ux = true; th.classList.add('ux-ord'); th.tabIndex = 0; th.title = 'Ordenar';
    const atual = uxOrdem.get(th.closest('table'));
    th.setAttribute('aria-sort', atual && atual.col === th.cellIndex ? (atual.dir === 1 ? 'ascending' : 'descending') : 'none');
    const ordenar = () => {
      const tab = th.closest('table'), col = th.cellIndex, o = uxOrdem.get(tab);
      const dir = o && o.col === col ? -o.dir : (/\bn\b/.test(th.className) ? -1 : 1);
      uxOrdem.set(tab, {col, dir});
      $$('th.ux-ord', tab.tHead).forEach(x => x.setAttribute('aria-sort', 'none'));
      th.setAttribute('aria-sort', dir === 1 ? 'ascending' : 'descending');
      uxOrdena(tab.tBodies[0], col, dir);
    };
    th.addEventListener('click', ordenar);
    th.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' '){ e.preventDefault(); ordenar(); } });
  });
}
function uxRotulos(tab){
  if (!tab || !tab.tBodies[0]) return;
  const cab = tab.tHead ? Array.from(tab.tHead.rows[0] ? tab.tHead.rows[0].cells : []).map(th => th.textContent.trim()) : [];
  if (cab.length < 3) return;
  tab.classList.add('ux-cartoes');
  Array.from(tab.tBodies[0].rows).forEach(r => Array.from(r.cells).forEach((td, i) => { if (td.colSpan === 1 && !td.hasAttribute('data-rotulo')) td.setAttribute('data-rotulo', cab[i] || ''); }));
}
function uxLinhasTeclado(tb){ uxRotulos(tb.closest('table')); Array.from(tb.rows).forEach(r => { if (r.classList.contains('click') && !r.hasAttribute('tabindex')){ r.tabIndex = 0; r.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === r){ e.preventDefault(); r.click(); } }); } }); }

/* --- filtros com contagem --- */
const UX_FILTROS = [{view:'v-execucoes', tb:'#runs', total:() => (RUNS || []).length, nome:'execuções'}, {view:'v-falhas', tb:'#fails', total:() => (FAILS || []).length, nome:'falhas'}];
function uxContagens(){
  UX_FILTROS.forEach(f => {
    const sec = document.getElementById(f.view), tb = $(f.tb); if (!sec || !tb) return;
    const filtros = $('.filters', sec); if (!filtros) return;
    let info = $('.ux-filtro-info', filtros);
    if (!info){
      info = h('div', {class:'ux-filtro-info', 'aria-live':'polite'}, h('span'), h('button', {type:'button', text:'Limpar filtros', onclick:() => { $$('select, input', filtros).forEach(el => { el.value = el.tagName === 'SELECT' ? el.options[0].value : ''; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); }); }}));
      filtros.append(info);
    }
    const n = Array.from(tb.rows).filter(r => !r.querySelector('td[colspan]') && r.style.display !== 'none').length, tot = f.total();
    const ativo = $$('select, input', filtros).some(el => el.value);
    info.firstChild.textContent = ativo ? n + ' de ' + tot + ' ' + f.nome : tot + ' ' + f.nome;
    info.lastChild.style.display = ativo ? '' : 'none';
  });
}

/* --- indicadores clicáveis e contagem na primeira abertura --- */
const UX_KPI = [['Ver execuções', () => uxIr('execucoes', () => uxDefinir('#fx-status', ''))], ['Ver as que falharam', () => uxIr('execucoes', () => uxDefinir('#fx-status', 'Falhou'))], ['Ver custos por tarefa', () => uxIr('custos')], ['Ver custos', () => uxIr('custos')]];
function uxKpis(){
  $$('#kpis > .card.kpi').forEach((c, i) => {
    const a = UX_KPI[i]; if (!a || c.__ux) return;
    c.__ux = true; c.classList.add('ux-link'); c.tabIndex = 0; c.setAttribute('role', 'link'); c.setAttribute('aria-label', ($('.l', c) || c).textContent + ': ' + a[0]);
    c.append(h('div', {class:'ux-ir', text:a[0] + ' →'}));
    c.addEventListener('click', a[1]); c.addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); a[1](); } });
  });
  if (!UX.contou && !uxReduzMov() && $$('#kpis .v').length){
    UX.contou = true;
    $$('#kpis .v, #cost-kpis .v').forEach(el => {
      const fim = el.textContent, m = fim.match(/[\d.,]+/); if (!m) return;
      const alvo = parseFloat(m[0].replace(/\./g, '').replace(',', '.')); if (!isFinite(alvo) || alvo === 0) return;
      const casas = (m[0].split(',')[1] || '').length, t0 = performance.now();
      const passo = t => { const p = Math.min(1, (t - t0) / 700), v = alvo * (1 - Math.pow(1 - p, 3)); el.textContent = fim.replace(m[0], v.toLocaleString('pt-BR', {minimumFractionDigits:casas, maximumFractionDigits:casas})); if (p < 1) requestAnimationFrame(passo); else el.textContent = fim; };
      requestAnimationFrame(passo);
    });
  }
}

/* --- ao vivo --- */
function uxAoVivo(){
  const top = $('#v-geral .topline'); if (!top) return;
  let s = $('.ux-ao-vivo', top);
  if (!s){ s = h('span', {class:'ux-ao-vivo', 'aria-live':'off'}, h('i'), h('span')); const demo = $('.demo', top); demo ? demo.replaceWith(s) : top.insertBefore(s, $('.right', top)); }
  UX.atualizado = Date.now(); uxRelogio();
}
function uxRelogio(){
  const s = $('.ux-ao-vivo span'); if (!s || !UX.atualizado) return;
  const seg = Math.round((Date.now() - UX.atualizado) / 1000);
  s.textContent = seg < 10 ? 'Atualizado agora' : seg < 60 ? 'Atualizado há ' + seg + ' s' : 'Atualizado há ' + Math.round(seg / 60) + ' min';
  $('.ux-ao-vivo').classList.toggle('parado', seg > 300);
}
setInterval(uxRelogio, 5000);

/* --- solicitar: sugestões e envio rápido --- */
function uxSugestoes(){
  const obj = $('#obj'); if (!obj) return;
  let box = $('#ux-sug');
  if (!box){ box = h('div', {class:'ux-sugestoes', id:'ux-sug'}); obj.after(box); const btn = $('#req-form button[type=submit]'); if (btn) btn.after(h('span', {class:'ux-dica-envio', text:'ou Ctrl+Enter'})); }
  const jor = (typeof JOR !== 'undefined' && JOR && JOR.jornadas) ? JOR.jornadas.flatMap(j => (j.objetivos || []).filter(o => !/^\s*(aguardar|esperar)\b/i.test(o))) : [];
  const recentes = (RUNS || []).filter(r => r.tipoK === 'executar' && r.status === 'Passou').map(r => r.obj);
  const lista = [...new Set([...jor, ...recentes])].slice(0, 6);
  box.replaceChildren(...(lista.length ? [h('span', {text:'Usar de novo:'})] : []), ...lista.map(t => h('button', {type:'button', class:'ux-chip', title:t, text: t.length > 60 ? t.slice(0, 58) + '…' : t, onclick:() => { obj.value = t; obj.dispatchEvent(new Event('input', {bubbles:true})); obj.focus(); }})));
}

/* --- mapa: zoom e arrastar --- */
let uxBase = null, uxVb = null;
function uxVbSet(v){ uxVb = v; $('#flow').setAttribute('viewBox', v.join(' ')); }
function uxZoom(f, cx, cy){ if (!uxVb) return; const [x, y, w, hh] = uxVb; const nw = Math.min(Math.max(w * f, uxBase[2] * 0.25), uxBase[2] * 3), nh = nw * hh / w; cx = cx == null ? x + w / 2 : cx; cy = cy == null ? y + hh / 2 : cy; uxVbSet([cx - (cx - x) * nw / w, cy - (cy - y) * nh / hh, nw, nh]); }
function uxAjusta(){ if (uxBase) uxVbSet(uxBase.slice()); }
/* área do mapa do tamanho da caixa; começa em escala 1:1 pela esquerda e o resto se vê arrastando ou em "Ajustar" */
function uxMapaInicial(){
  const svg = $('#flow'); if (!svg || !uxBase) return;
  const caixa = svg.parentElement, cw = caixa.clientWidth; if (!cw) return;
  const alt = Math.min(Math.max(uxBase[3], 300), 560);
  svg.style.width = '100%'; svg.style.maxWidth = '100%'; svg.style.height = alt + 'px'; caixa.style.overflowX = 'hidden';
  const esc = alt / uxBase[3], larg = cw / esc;
  const cabe = cw / uxBase[2] >= 0.6;
  uxVbSet(larg >= uxBase[2] || cabe ? uxBase.slice() : [uxBase[0], uxBase[1], larg, uxBase[3]]);
  if (cabe) svg.style.height = Math.max(240, Math.min(alt, uxBase[3] * cw / uxBase[2])) + 'px';
}
function uxMapa(){
  const svg = $('#flow'); if (!svg || svg.__ux) return;
  svg.__ux = true; svg.classList.add('ux-arrastavel');
  const caixa = svg.parentElement; caixa.style.position = 'relative';
  caixa.append(h('div', {class:'ux-zoom', role:'group', 'aria-label':'Zoom do mapa'},
    h('button', {type:'button', text:'+', title:'Aproximar (+)', 'aria-label':'Aproximar', onclick:() => uxZoom(0.8)}),
    h('button', {type:'button', text:'−', title:'Afastar (−)', 'aria-label':'Afastar', onclick:() => uxZoom(1.25)}),
    h('button', {type:'button', class:'ux-ajustar', text:'Ajustar', title:'Ajustar à tela (0)', onclick:uxAjusta})),
    h('div', {class:'ux-zoom-dica', text:'Arraste para mover; Ctrl + roda do mouse para zoom'}));
  const lerBase = () => { const v = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number); if (uxVb && v.every((x, i) => Math.abs(x - uxVb[i]) < 1e-6)) return; /* fomos nós */ if (v.length === 4 && v.every(isFinite)){ uxBase = v.slice(); uxVb = v.slice(); setTimeout(uxMapaInicial, 0); } };
  lerBase(); new MutationObserver(lerBase).observe(svg, {attributes:true, attributeFilter:['viewBox']});
  const ponto = e => { const r = svg.getBoundingClientRect(); return [uxVb[0] + (e.clientX - r.left) / r.width * uxVb[2], uxVb[1] + (e.clientY - r.top) / r.height * uxVb[3]]; };
  svg.addEventListener('wheel', e => { if (!(e.ctrlKey || e.metaKey) || !uxVb) return; e.preventDefault(); const [cx, cy] = ponto(e); uxZoom(e.deltaY > 0 ? 1.12 : 0.89, cx, cy); }, {passive:false});
  let arr = null;
  svg.addEventListener('pointerdown', e => { if (e.button !== 0 || e.target.closest('.stn') || !uxVb) return; arr = {x:e.clientX, y:e.clientY, vb:uxVb.slice(), moveu:false}; svg.setPointerCapture(e.pointerId); });
  svg.addEventListener('pointermove', e => { if (!arr) return; const r = svg.getBoundingClientRect(), dx = (e.clientX - arr.x) / r.width * arr.vb[2], dy = (e.clientY - arr.y) / r.height * arr.vb[3]; if (Math.abs(e.clientX - arr.x) + Math.abs(e.clientY - arr.y) > 3){ arr.moveu = true; svg.classList.add('ux-arrastando'); } uxVbSet([arr.vb[0] - dx, arr.vb[1] - dy, arr.vb[2], arr.vb[3]]); });
  const solta = () => { arr = null; svg.classList.remove('ux-arrastando'); };
  svg.addEventListener('pointerup', solta); svg.addEventListener('pointercancel', solta);
}

/* --- celular: menu em gaveta --- */
function uxTitulo(){ const t = $('#ux-titulo-cel'); if (t) t.textContent = UX.titulo[current()] || 'Visão geral'; }
$('#ux-abrir-menu').addEventListener('click', () => document.body.classList.add('ux-menu-aberto'));
$('#ux-busca-cel').addEventListener('click', uxAbre);
$('#ux-fundo-menu').addEventListener('click', () => document.body.classList.remove('ux-menu-aberto'));
document.addEventListener('click', e => { if (e.target.closest('.app > aside a')) document.body.classList.remove('ux-menu-aberto'); });

/* --- ligação --- */
function uxAtualiza(){ uxPreparaTabelas(); uxKpis(); uxContagens(); uxSugestoes(); uxMapa(); uxTitulo(); if (current() === 'mapa') uxMapaInicial(); }
function uxInit(){
  const side = $('#side');
  if (side && !$('.ux-busca')) side.before(h('button', {type:'button', class:'ux-busca', onclick:uxAbre, 'aria-label':'Buscar e executar (Ctrl+K)'}, 'Buscar…', h('kbd', {text: /Mac/.test(navigator.platform) ? '⌘K' : 'Ctrl K'})));
  uxAoVivo(); uxAtualiza();
  new MutationObserver(() => { uxAoVivo(); uxKpis(); }).observe($('#kpis'), {childList:true});
  window.addEventListener('hashchange', () => setTimeout(uxAtualiza, 30));
}
`;
