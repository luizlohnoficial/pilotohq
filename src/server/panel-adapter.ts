import { readFileSync } from 'node:fs';
import { CONFIG_HTML, CONFIG_JS } from './panel-config-ui.js';
import { UX_CSS, UX_HTML, UX_JS } from './panel-ux.js';
import { JOURNEYS_HTML, JOURNEYS_JS } from './panel-journeys-ui.js';
import { CODE_JS } from './panel-code-ui.js';

/**
 * Liga o painel (protótipo aprovado) aos dados reais do agente.
 * O servidor troca os dados de exemplo pelos da API e as ações simuladas por chamadas reais.
 */

const CLIENT = String.raw`
/* ---------- dados reais: injetado pelo servidor do agente ---------- */
const TOKEN = new URLSearchParams(location.search).get('token') || (() => { try { return localStorage.getItem('agente_token') || ''; } catch { return ''; } })();
try { if (TOKEN) localStorage.setItem('agente_token', TOKEN); } catch {}
async function api(path, opts = {}){
  const r = await fetch(path, {...opts, headers:{'content-type':'application/json', ...(TOKEN ? {authorization:'Bearer ' + TOKEN} : {}), ...(opts.headers || {})}});
  const isJson = (r.headers.get('content-type') || '').includes('json');
  const body = isJson ? await r.json() : await r.text();
  if (!r.ok) throw new Error((body && body.erro) || body || ('HTTP ' + r.status));
  return body;
}
let MAPS = {}, COSTROWS = [], BYTASK = [], ALVOS = [], CACHES = null;
function renderCaches(){
  const box = $('#ov-caches'); if (!box || !CACHES) return;
  const nomes = {reconhecimento:['Reconhecimento de tela', 'telas achadas pelo hash, sem cálculo nem IA'], caminhos:['Caminhos no grafo', 'rotas reaproveitadas'], ia:['Respostas de IA', 'perguntas respondidas pelo cache'], painel:['Dados do painel', 'montagens evitadas']};
  box.replaceChildren(...Object.entries(nomes).map(([k, [n, d]]) => { const c = CACHES[k], t = c.acertos + c.faltas; return kpi(n, t ? nf(c.acertos / t * 100, 0, 0) + '%' : '–', t ? nf(c.acertos, 0, 0) + ' de ' + nf(t, 0, 0) + ' ' + d : 'sem uso ainda'); }));
}
const TASK_NAMES = {nomear_tela:'Dar nome a telas novas', reconhecer_tela:'Reconhecer tela ambígua', decidir_acao:'Desvio no caminho', planejar:'Planejar teste em PT-BR', explorar:'Desatolar a exploração', asserir:'Verificação em texto livre', conduzir:'Conduzir o teste (IA total)'};
const TIER_NAMES = {haiku:'Claude Haiku 5.5', sonnet:'Claude Sonnet 5.5', opus:'Claude Opus 5.5', local:'Modelo local na GPU', cache:'Cache'};
function aplicarMapa(plat){
  const m = MAPS[plat] || {screens:[], lines:[], status:{}};
  SCREENS = m.screens; LINES = m.lines;
  // o mapa real cresce com o app: área do desenho do tamanho do grafo, com rolagem lateral
  const svg = $('#flow');
  if (svg && m.width){ svg.setAttribute('viewBox', '0 0 ' + m.width + ' ' + m.height); svg.style.width = Math.max(m.width, 560) + 'px'; svg.style.maxWidth = 'none'; svg.parentElement.style.overflowX = 'auto'; }
  if (!SCREENS.some(x => x.id === selScreen)) selScreen = SCREENS[0] ? SCREENS[0].id : null;
}
function diasDe(rows, from, to){
  const out = [];
  for (let i = from; i > to; i--){
    const d = new Date(NOW.getTime() - (i - 1)*864e5);
    const k = new Date(d.getTime() - 3*3600e3).toISOString().slice(0, 10);
    const rs = rows.filter(r => r.d === k);
    const sum = f => rs.reduce((a, r) => a + r[f], 0);
    out.push({d, device:sum('device'), ia:sum('ia'), execs:sum('execs'), calls:sum('calls'), steps:sum('steps'), aiSteps:sum('aiSteps')});
  }
  return out;
}
async function carregar(){
  const d = await api('/api/painel');
  NOW = new Date(d.now);
  MAPS = d.map;
  SCREEN_STATUS = Object.fromEntries(Object.entries(d.map).map(([p, m]) => [p, m.status]));
  const selPlat = $('#map-plat');
  if (!selPlat.dataset.tocado && !(MAPS[selPlat.value] && MAPS[selPlat.value].screens.length)){
    const comMapa = ['android', 'ios', 'web'].find(p => MAPS[p] && MAPS[p].screens.length);
    if (comMapa) selPlat.value = comMapa;
  }
  aplicarMapa(selPlat.value);
  ELEMS = d.elems;
  RUNS = d.runs.map(r => ({...r, inicio:new Date(r.inicio)}));
  QUEUE = RUNS.filter(r => r.status === 'Na fila' || r.status === 'Rodando' || r.status === 'Em espera');
  FAILS = d.fails;
  COSTROWS = d.costRows; BYTASK = d.byTask; ALVOS = d.alvos; CACHES = d.caches || null; renderCaches();
  JOURNEYS = d.journeys;
  DAYS = diasDe(COSTROWS, 90, 0);
  MONTHS = d.byMonth.map(m => {
    const rows = COSTROWS.filter(r => r.d.slice(0, 7) === m.month);
    const steps = rows.reduce((a, r) => a + r.steps, 0), ai = rows.reduce((a, r) => a + r.aiSteps, 0);
    const [yy, mm] = m.month.split('-');
    return {m:['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'][+mm - 1] + '/' + yy.slice(2), execs:m.runs, device:m.device + m.infra, ia:m.ia, sem: steps ? (1 - ai/steps)*100 : 100, obs: m.budget ? ('orçamento US$ ' + nf(m.budget,2,2)) : ''};
  });
  DEVICES = {android:{bs:[], local:[]}, ios:{bs:[], local:[]}, web:{bs:[], local:[]}};
  ALVOS.forEach(a => DEVICES[a.plat][a.bs ? 'bs' : 'local'].push(a.id));
  Object.values(DEVICES).forEach(p => Object.keys(p).forEach(k => { if (!p[k].length) p[k] = ['(não configurado)']; }));
  const modoSel = $('#modo'); if (modoSel && !modoSel.dataset.tocado) modoSel.value = d.cfg.modoPadrao;
  const tetoEx = $('#teto'); if (tetoEx && !tetoEx.dataset.tocado) tetoEx.value = d.cfg.tetoPorExecucao;
  CFG.teto = d.cfg.teto; CFG.allowed = d.cfg.allowed.length ? d.cfg.allowed : ['(nenhum fluxo liberado)'];
  const teto = $('#cfg-teto'); if (teto) teto.value = d.cfg.teto;
  const sel = $('#c-jor'); const first = sel.options[0];
  sel.replaceChildren(first, ...JOURNEYS.map(j => h('option', {value:j.id, text:j.n})));
}
async function recarregar(){
  try { await carregar(); } catch (e) { toast('Sem conexão com o agente: ' + e.message); return; }
  refresh(); if (current() === 'mapa') drawFlow(); if (current() === 'custos'){ drawCost(); renderMonths(); }
}
$('#map-plat').addEventListener('change', () => { $('#map-plat').dataset.tocado = '1'; aplicarMapa($('#map-plat').value); }, true);
function conectarEventos(){
  let t = null;
  try {
    const es = new EventSource('/api/events' + (TOKEN ? '?token=' + encodeURIComponent(TOKEN) : ''));
    es.onmessage = () => { clearTimeout(t); t = setTimeout(recarregar, 500); };
  } catch {}
}
function costFilter(){
  const per = +$('#c-per').value, plat = $('#c-plat').value, jor = $('#c-jor').value;
  const rows = COSTROWS.filter(r => (!plat || r.plat === plat) && (!jor || r.jor === jor));
  const days = diasDe(rows, per, 0), prev = diasDe(rows, 2*per, per);
  return {per, plat, jor, rows, days, prevTotal: prev.reduce((a, d) => a + d.device + d.ia, 0)};
}
function renderCostKpis(){
  const f = costFilter();
  const ia = f.days.reduce((a, d) => a + d.ia, 0), dev = f.days.reduce((a, d) => a + d.device, 0);
  const execs = f.days.reduce((a, d) => a + d.execs, 0);
  const delta = f.prevTotal ? (ia + dev)/f.prevTotal - 1 : 0;
  $('#cost-kpis').replaceChildren(
    kpiMeter('IA no período', usd(ia), 'teto de ' + usd(CFG.teto*f.per/30) + ' no período', ia/Math.max(1e-9, CFG.teto*f.per/30)),
    kpi('Device no período', usd(dev), 'minutos de device, rateados por execução'),
    kpi('Custo por execução', execs ? usd((ia + dev)/execs) : '–', nf(execs,0,0) + ' execuções no período'),
    kpi('Vs. período anterior', f.prevTotal ? (delta > 0 ? '+' : '') + nf(delta*100,0,0) + '%' : '–', f.prevTotal ? 'gasto total, IA e device' : 'sem dados anteriores'));
  $('#c-title').textContent = 'Gasto por dia, últimos ' + f.per + ' dias (US$)';
  const tb = $('#by-task'); tb.replaceChildren();
  if (!BYTASK.length) tb.append(h('tr', null, h('td', {colspan:'4', class:'hint', text:'Nenhuma chamada de IA nos últimos 90 dias.'})));
  BYTASK.forEach(t => {
    const tier = Object.entries(t.tiers).sort((a, b) => b[1] - a[1])[0];
    tb.append(h('tr', null, h('td', {text:TASK_NAMES[t.task] || t.task}), h('td', {text: tier ? TIER_NAMES[tier[0]] || tier[0] : '–'}), h('td', {class:'n', text:nf(t.calls,0,0)}), h('td', {class:'n', text:usd(t.usd)})));
  });
  renderJourneys(f); renderMonths();
}
function renderJourneys(f){
  const tb = $('#by-jor'); tb.replaceChildren();
  const prevRows = COSTROWS.filter(r => (!f.plat || r.plat === f.plat));
  JOURNEYS.filter(j => !f.jor || j.id === f.jor).forEach(j => {
    const ds = diasDe(f.rows.filter(r => r.jor === j.id), f.per, 0), ps = diasDe(prevRows.filter(r => r.jor === j.id), 2*f.per, f.per);
    const s = k => ds.reduce((a, d) => a + d[k], 0);
    const dev = s('device'), ia = s('ia'), execs = s('execs'), steps = s('steps'), ai = s('aiSteps');
    const prev = ps.reduce((a, d) => a + d.device + d.ia, 0);
    const trend = prev ? (dev + ia)/prev - 1 : null;
    tb.append(h('tr', {class:'click', tabindex:'0', onclick:() => { openJor = openJor === j.id ? null : j.id; renderJourneys(f); }},
      h('td', null, h('b', {text:j.n})), h('td', {class:'n', text:String(j.telas)}), h('td', {class:'n', text:nf(execs,0,0)}), h('td', {class:'n', text:usd(dev)}), h('td', {class:'n', text:usd(ia)}),
      h('td', {class:'n', text:usd(dev + ia)}), h('td', {class:'n', text: execs ? usd((dev + ia)/execs) : '–'}), h('td', {class:'n', text: steps ? nf((1 - ai/steps)*100,1,1) + '%' : '–'}),
      h('td', {class:'n', text: trend === null ? '–' : (trend > 0 ? '+' : '') + nf(trend*100,0,0) + '%'})));
    if (openJor === j.id){
      const rs = RUNS.filter(r => r.jornada === j.n).slice(0, 6);
      tb.append(h('tr', null, h('td', {colspan:'9', style:'background:var(--neutral-soft)'},
        h('div', {class:'hint', style:'margin-bottom:6px', text: rs.length ? 'Execuções recentes desta jornada:' : 'Nenhuma execução desta jornada no período.'}),
        ...rs.map(r => h('div', {style:'display:flex; justify-content:space-between; gap:10px; padding:4px 0; font-size:13.5px'}, h('span', null, h('b', {text:r.obj}), ' ', h('span', {class:'hint', text:'(' + r.id + ')'})), h('span', {text: usd(r.custo) + ' de IA, ' + r.calls + ' chamadas'}))))));
    }
  });
}
async function submitReq(o){
  try {
    let alvo = o.device && o.device !== '(não configurado)' ? o.device : null;
    if (!alvo){ const a = ALVOS.find(a => a.plat === o.plat && a.bs === (o.alvo === 'bs')) || ALVOS.find(a => a.plat === o.plat); alvo = a && a.id; }
    if (!alvo && o.tipoK !== 'exportar'){ toast('Nenhum alvo configurado para essa plataforma no agente.yaml.'); return; }
    const minutos = parseInt(($('#dur') || {}).value, 10) || undefined;
    const modo = ($('#modo') || {}).value || undefined, tetoUsd = parseFloat(($('#teto') || {}).value) || undefined;
    const r = await api('/api/requests', {method:'POST', body:JSON.stringify({tipo:o.tipoK, alvo: alvo || '', objetivo:o.obj, minutos, modo: o.tipoK === 'executar' || o.tipoK === 'explorar' ? modo : undefined, tetoUsd})});
    toast(r.id + ' entrou na fila.'); $('#obj').value = '';
    await recarregar();
  } catch (e){ toast('Pedido não enviado: ' + e.message); }
}
/* Fila com esperas: jornadas com processo assíncrono ficam "Em espera" e continuam sozinhas. */
function renderLive(){
  const box = $('#live'); box.replaceChildren();
  const ativos = QUEUE.filter(q => q.status !== 'Em espera'), espera = QUEUE.filter(q => q.status === 'Em espera');
  $('#live-count').textContent = String(ativos.length) + (espera.length ? ' + ' + espera.length + ' em espera' : '');
  if (!QUEUE.length){ box.append(h('div', {class:'empty', text:'Nada rodando agora. Envie um pedido em Solicitar ao agente.'})); return; }
  const quandoTxt = ts => { const d = new Date(ts); return d.toLocaleString('pt-BR', {day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit', timeZone:'America/Sao_Paulo'}); };
  const item = q => {
    const etapa = q.etapas ? 'Etapa ' + Math.min(q.done + 1, q.passos) + ' de ' + q.passos + (q.etapas[q.done] ? ': ' + q.etapas[q.done] : '') : 'Passo ' + q.done + ' de ' + q.passos;
    const info = q.espera ? (q.espera.pausarApos ? 'Pausa pedida: entra em espera ao fim da etapa atual.' : q.espera.ate ? 'Retoma sozinha em ' + quandoTxt(q.espera.ate) + '.' + (q.espera.motivo && !/^aguard/i.test(q.espera.motivo) ? ' ' + q.espera.motivo + '.' : '') : 'Em espera manual: só continua quando alguém retomar.') : '';
    const acoes = [];
    if (q.status === 'Em espera') acoes.push(h('button', {class:'btn small primary', type:'button', text:'Retomar agora', title:'Pula o resto da espera e volta para a fila', onclick:() => retomar(q)}));
    if (q.status === 'Na fila' || q.status === 'Em espera' || (q.status === 'Rodando' && q.tipoK === 'jornada' && !(q.espera && q.espera.pausarApos))) acoes.push(h('button', {class:'btn small', type:'button', text: q.status === 'Em espera' ? 'Adiar' : 'Colocar em espera', onclick:() => colocarEmEspera(q)}));
    if (q.status !== 'Rodando') acoes.push(h('button', {class:'btn small danger', type:'button', text:'Cancelar', onclick:() => cancel(q)}));
    return h('div', {class:'live-item'},
      h('div', null, h('div', {class:'t', text:q.id + ': ' + q.obj}), h('div', {class:'m', text:q.tipo + ', ' + platName(q.plat) + ', ' + q.device + '. ' + etapa}), info ? h('div', {class:'m', style:'color:var(--ink-2)', text:info}) : null),
      h('div', {style:'display:flex; gap:8px; align-items:center; flex-wrap:wrap; justify-content:flex-end'}, stat(q.status), ...acoes),
      h('div', {class:'progress'}, h('i', {style:'width:' + (q.passos ? (q.done/q.passos*100).toFixed(0) : 0) + '%'})));
  };
  ativos.forEach(q => box.append(item(q)));
  if (espera.length){ box.append(h('div', {class:'hint', style:'margin:12px 0 4px; font-weight:600', text:'Em espera (processos assíncronos)'})); espera.forEach(q => box.append(item(q))); }
}
function retomar(q){ api('/api/requests/' + q.id + '/retomar', {method:'POST'}).then(() => { toast(q.id + ' retomado: voltou para a fila.'); recarregar(); }).catch(e => toast(e.message)); }
function colocarEmEspera(q){
  const resp = prompt('Colocar ' + q.id + ' em espera.\nDeixe vazio para esperar até alguém retomar, informe minutos (ex.: 45) ou um horário (ex.: 22:00).', '');
  if (resp === null) return;
  const v = resp.trim(); let corpo = {};
  if (/^\d+$/.test(v)) corpo = {minutos: +v};
  else if (/^\d{1,2}:\d{2}$/.test(v)){ const [hh, mm] = v.split(':').map(Number); const d = new Date(); d.setHours(hh, mm, 0, 0); if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); corpo = {ate: d.getTime()}; }
  else if (v){ toast('Use minutos (45) ou horário (22:00).'); return; }
  api('/api/requests/' + q.id + '/espera', {method:'POST', body:JSON.stringify(corpo)}).then(r => { toast(r.status === 'Rodando' ? 'Pausa registrada: entra em espera ao fim da etapa atual.' : q.id + ' em espera.'); recarregar(); }).catch(e => toast(e.message));
}
function cancel(q){ api('/api/requests/' + q.id, {method:'DELETE'}).then(() => { toast(q.id + ' cancelado.'); recarregar(); }).catch(e => toast(e.message)); }
function estimate(){
  const t = tipoAtual(), modo = $('#modo').value, ia = modo === 'ia_total';
  $('#f-obj').style.display = t === 'executar' ? '' : 'none';
  $('#f-dur').style.display = t === 'explorar' ? '' : 'none';
  $('#f-modo').style.display = t === 'executar' || t === 'explorar' ? '' : 'none';
  const teto = parseFloat($('#teto').value) || 0;
  const txt = {
    executar: ia
      ? 'IA total: um modelo forte decide cada passo (cerca de 15 a 40 chamadas por teste, alguns centavos de dólar; para no teto de ' + usd(teto) + '). Se adapta a telas novas e mudanças de layout, e o caminho percorrido entra no mapa.'
      : 'Econômico: o caminho roda pelo mapa e pelas regras; a IA entra só se a tela for desconhecida ou houver desvio. Em caminho conhecido o custo de IA é zero.',
    explorar: ia
      ? 'Exploração por ' + $('#dur').value + ' min com a IA escolhendo cada passo, até ' + usd(teto) + '. Para nas telas de confirmação.'
      : 'Exploração por ' + $('#dur').value + ' min: regras escolhem o caminho e a IA só entra quando a cobertura para de crescer, normalmente centavos.',
    mapear: 'Mapeamento incremental: revisita só telas que mudaram; nomes pelo título, IA só em tela sem título.',
    exportar: 'Gera specs a partir dos testes que passaram. Não usa IA.'
  }[t];
  $('#estimate').textContent = txt + ($('#alvo').value === 'bs' ? ' Usa uma paralela do BrowserStack enquanto roda.' : ' Roda no aparelho ou máquina local.');
}
$('#modo').addEventListener('change', e => { e.target.dataset.tocado = '1'; estimate(); });
$('#teto').addEventListener('input', e => { e.target.dataset.tocado = '1'; estimate(); });
async function importarCsv(text){
  try {
    const r = await api('/api/knowledge/import', {method:'POST', headers:{'content-type':'text/csv'}, body:text});
    toast(r.importacao.elementosCriados + ' elementos novos, ' + r.importacao.elementosAtualizados + ' atualizados, ' + r.importacao.telasCriadas + ' telas novas. A conferência roda no próximo mapeamento.');
    await recarregar();
  } catch (e){ toast('Importação recusada: ' + e.message); }
}
`;

/**
 * Fontes da marca PilotHQ embutidas no HTML (SIL OFL): o painel roda na rede do cliente,
 * sem depender de CDN. Lidas uma vez e guardadas.
 */
const FONTES: [string, string, string][] = [
  ['Bricolage Grotesque', '800', 'bricolage-grotesque-latin-800-normal.woff2'],
  ['Instrument Sans', '400', 'instrument-sans-latin-400-normal.woff2'],
  ['Instrument Sans', '600', 'instrument-sans-latin-600-normal.woff2'],
  ['Instrument Sans', '700', 'instrument-sans-latin-700-normal.woff2'],
  ['JetBrains Mono', '400', 'jetbrains-mono-latin-400-normal.woff2'],
];
let fontesCss: string | undefined;
function fontFaces(): string {
  if (fontesCss !== undefined) return fontesCss;
  const dir = new URL('../../painel/fonts/', import.meta.url);
  fontesCss = FONTES.map(([fam, peso, arq]) => {
    try { return `@font-face{font-family:"${fam}";font-weight:${peso};font-style:normal;font-display:swap;src:url(data:font/woff2;base64,${readFileSync(new URL(arq, dir)).toString('base64')}) format("woff2")}`; }
    catch { return ''; } // sem o arquivo, cai na fonte do sistema
  }).join('\n');
  return fontesCss;
}

export function adaptPanel(html: string, info: { build?: string } = {}): string {
  let out = html;
  const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const lets = ['NOW', 'DEVICES', 'SCREENS', 'LINES', 'SCREEN_STATUS', 'ELEMS', 'DAYS', 'JOURNEYS', 'MONTHS'];
  for (const name of lets) out = out.replace(new RegExp(`const ${name} = `), `let ${name} = `);
  const swaps: [string | RegExp, string][] = [
    // mapa: marcador fixo do protótipo
    [/\s*svg\.append\(s\('line', \{x1:481, y1:106[^\n]*\n/, '\n'],
    ['<span class="demo">Protótipo com dados de exemplo</span>', ''],
    ['<span class="demo">Telas ilustrativas</span>', ''],
    ['${SCREENS.length} telas no mapa Android, ${Object.values(ELEMS).flat().length} elementos de exemplo.', '${SCREENS.length} telas no mapa da plataforma selecionada, ${Object.values(ELEMS).flat().length} elementos conhecidos.'],
    ['Build Android <b>4.12.0 (812)</b><br>Build iOS <b>4.12.0 (790)</b>', `Build <b>${esc(info.build ?? 'não informado')}</b>`],
    // detalhe da tela: aguenta mapa vazio e mostra a última visita real
    ["const x = SCREENS.find(z => z.id === selScreen), plat = $('#map-plat').value, key = SCREEN_STATUS[plat][x.id];",
      "const x = SCREENS.find(z => z.id === selScreen), plat = $('#map-plat').value; if (!x){ $('#screen-detail').replaceChildren(h('div', {class:'empty', text:'Nenhuma tela mapeada nesta plataforma. Peça um mapeamento em Solicitar ao agente.'})); return; } const key = SCREEN_STATUS[plat][x.id];"],
    ["hhmm(RUNS[2].inicio)", "(x.visto ? hhmm(new Date(x.visto)) : '–')"],
    ["nf((1 - calls/steps)*100,1,1) + '%'", "(steps ? nf((1 - calls/steps)*100,1,1) + '%' : '–')"],
    ['<option value="ios">iOS</option></select>', '<option value="ios">iOS</option><option value="web">Web</option></select>'],
    // falhas: ações reais
    ["f.sit = 'Bug aberto'; toast(`Bug criado no Azure Boards para ${f.id} (simulado).`); refresh();",
      "api('/api/findings/' + f.id + '/bug', {method:'POST'}).then(r => { toast(r.url ? ('Bug ' + r.id + ' criado no Azure Boards.') : 'Falha marcada como bug.'); recarregar(); }).catch(e => toast(e.message));"],
    ["f.sit = 'Descartada'; toast(`${f.id} descartada.`); refresh();",
      "api('/api/findings/' + f.id + '/discard', {method:'POST', body:JSON.stringify({motivo:'descartada no painel'})}).then(() => { toast(f.id + ' descartada.'); recarregar(); }).catch(e => toast(e.message));"],
    ["toast(`${n} elementos importados como \"importado\". A conferência roda no próximo mapeamento.`); renderRecon(n);", 'importarCsv(text).then(() => renderRecon(n));'],
    ["toast('Configurações salvas e registradas na auditoria (simulado).'); refresh();",
      "api('/api/config', {method:'PUT', body:JSON.stringify({tetoMensalUsd:CFG.teto})}).then(() => { toast('Configurações salvas e registradas na auditoria.'); recarregar(); }).catch(e => toast(e.message));"],
    ["toast('No produto, gera o spec a partir deste caminho.')", "submitReq({tipoK:'exportar', plat:r.plat, obj:'Specs das execuções que passaram'})"],
    // AGT-1405: acerto dos caches na visão geral
    ['          <div class="card"><h2>Últimas execuções<a class="more" href="#execucoes">Ver todas</a></h2><div class="tw"><table><tbody id="ov-runs"></tbody></table></div></div>\n        </div>\n      </section>',
     '          <div class="card"><h2>Últimas execuções<a class="more" href="#execucoes">Ver todas</a></h2><div class="tw"><table><tbody id="ov-runs"></tbody></table></div></div>\n        </div>\n        <div class="card" style="margin-top:16px"><h2>Velocidade: acerto dos caches</h2><p class="hint" style="margin-top:-6px">Quanto o agente reaproveitou em vez de recalcular ou chamar a IA, desde que subiu.</p><div class="grid g4" id="ov-caches"></div></div>\n      </section>'],
    // AGT-1502: causa provável na triagem de falhas
    ["h('div', {class:'hint', text:platName(f.plat) + ', caminho reproduzível e evidências anexadas'})", "h('div', {class:'hint', text:platName(f.plat) + (f.causa ? '. ' + f.causa : ', caminho reproduzível e evidências anexadas')})"],
    // Jornadas: tela própria de cadastro
    ["['mapa','Mapa de fluxos'],", "['mapa','Mapa de fluxos'],['jornadas','Jornadas'],"],
    ['      <section class="view" id="v-custos">', `${JOURNEYS_HTML}\n      <section class="view" id="v-custos">`],
    // Configurações: a tela do protótipo dá lugar à configuração gerenciada no banco
    ['            <div class="row">\n              <label class="f">Plataforma<select id="plat">',
      '            <label class="f" id="f-modo">Modo de execução<select id="modo"><option value="economico">Econômico: mapa e regras, IA só no desvio</option><option value="ia_total">IA total: a IA decide cada passo (como o DragonCrawl)</option></select></label>\n            <div class="row">\n              <label class="f">Plataforma<select id="plat">'],
    ['<button class="btn primary" id="save-cfg">Salvar</button>', '<button class="btn primary" id="save-cfg" style="display:none">Salvar</button>'],
    ['<p class="sub">Regras e limites que valem para todos os pedidos. Mudanças ficam registradas.</p>', '<p class="sub">Integrações, alvos, massa e regras do agente. Tudo fica no banco do agente, versionado e auditado; nada depende de arquivo.</p>'],
    ['<div class="grid g2">\n          <div class="card"><h2>Modelos por tarefa</h2>', '<div class="grid g2" id="cfg-prototipo" style="display:none">\n          <div class="card"><h2>Modelos por tarefa</h2>'],
    ['      </section>\n\n    </main>', `${CONFIG_HTML}\n      </section>\n\n    </main>`],
    ['fillDevices(); renderConfig(); renderRecon(0); drawFlow(); refresh(); show();',
      `${CLIENT}\n${CONFIG_JS}\n${JOURNEYS_JS}\n${CODE_JS}\n${UX_JS}\nwindow.addEventListener('hashchange', () => { if (current() === 'config') carregarConfig(); if (current() === 'conhecimento') carregarCodigo(); });\ncarregar().catch(e => toast('Sem conexão com o agente: ' + e.message)).finally(() => { fillDevices(); renderConfig(); renderRecon(0); drawFlow(); refresh(); show(); conectarEventos(); if (current() === 'config') carregarConfig(); if (current() === 'jornadas') carregarJornadas(); if (current() === 'conhecimento') carregarCodigo(); uxInit(); });`],
    // camada de usabilidade: busca/comandos, atalhos, ordenação, zoom do mapa, menu no celular
    ['</head>', `<style>${fontFaces()}\n${UX_CSS}</style>\n</head>`],
    [/<body>/, `<body>${UX_HTML}`],
  ];
  for (const [from, to] of swaps) {
    const before = out;
    out = typeof from === 'string' ? out.split(from).join(to) : out.replace(from, to);
    if (out === before) throw new Error(`Painel: trecho não encontrado para adaptar: ${String(from).slice(0, 60)}`);
  }
  return out;
}
