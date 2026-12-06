/**
 * Tela de Configurações gerenciadas do painel: integrações (BrowserStack, IA, OTP, Azure Boards, Teams),
 * alvos de execução, massa de teste, segurança, custos de device e usuários. Tudo grava no banco pela API,
 * versionado e auditado. Segredos chegam mascarados (••••1234) e só são trocados quando o admin digita outro.
 */
export const CONFIG_HTML = `
<style>
  #cfg-gerenciada input[type=password]{padding:8px 10px; border:1px solid var(--rule); border-radius:8px; background:var(--surface); color:inherit; font:inherit}
  #cfg-gerenciada input, #cfg-gerenciada select{min-width:0; width:100%; box-sizing:border-box}
  #cfg-gerenciada input[type=checkbox]{width:auto}
</style>
<div id="cfg-gerenciada" style="margin-top:4px">
  <p class="hint" id="cfg-aviso"></p>
  <div class="grid g2">
    <div class="card" id="cfg-bs"></div>
    <div class="card" id="cfg-app"></div>
    <div class="card" style="grid-column:1/-1" id="cfg-alvos"></div>
    <div class="card" id="cfg-ia"></div>
    <div class="card" id="cfg-seg"></div>
    <div class="card" id="cfg-otp"></div>
    <div class="card" id="cfg-massa"></div>
    <div class="card" id="cfg-codigo"></div>
    <div class="card" id="cfg-ado"></div>
    <div class="card" id="cfg-custos"></div>
    <div class="card" id="cfg-users"></div>
    <div class="card" id="cfg-hist"></div>
  </div>
</div>`;

export const CONFIG_JS = String.raw`
/* ---------- configurações gerenciadas (banco) ---------- */
let CONF = null;
const MASK = '••••';
const fld = (label, input, hint) => h('label', {style:'display:grid; gap:4px; font-size:13px; color:var(--ink-2); margin-bottom:10px'}, label, input, hint ? h('span', {class:'hint', text:hint}) : null);
const inp = (value, attrs = {}) => h('input', {type:'text', value: value == null ? '' : String(value), style:'width:100%; box-sizing:border-box', ...attrs});
const secret = (value) => inp(value || '', {type:'password', placeholder: value ? value : 'não definido', autocomplete:'new-password'});
const sel = (value, opts) => h('select', null, opts.map(([v, t]) => h('option', {value:v, text:t, selected: v === value ? true : null})));
const res = () => h('div', {class:'hint', style:'margin-top:8px; white-space:pre-wrap'});
const line = (cols, ...kids) => h('div', {style:'display:grid; grid-template-columns:' + cols + '; gap:8px; align-items:end'}, ...kids);
const bar = (...kids) => h('div', {style:'display:flex; gap:8px; flex-wrap:wrap; margin-top:6px'}, ...kids);
async function salvar(secao, valor, msgEl){
  try {
    const r = await api('/api/configuracoes/' + secao, {method:'PUT', body:JSON.stringify(valor)});
    toast('Salvo (versão ' + r.versao + '). Já vale para os próximos pedidos.');
    if (r.novosTokens) msgEl.textContent = 'Tokens gerados (aparecem só agora, copie e entregue a cada pessoa):\n' + r.novosTokens.map(t => t.nome + ': ' + t.token).join('\n');
    await carregarConfig(); await recarregar();
    return r;
  } catch (e){ if (msgEl) msgEl.textContent = 'Não salvou: ' + e.message; toast('Não salvou: ' + e.message); }
}
async function carregarConfig(){
  try { CONF = await api('/api/configuracoes'); }
  catch (e){ CONF = null; $('#cfg-gerenciada').replaceChildren(h('div', {class:'card'}, h('p', {text: /403|Perfil/.test(e.message) ? 'Só administradores veem e alteram as configurações.' : 'Não consegui ler as configurações: ' + e.message}))); return; }
  renderGerenciada();
}
function D(){ return (CONF && CONF.dados) || {}; }

function renderGerenciada(){
  const d = D();
  $('#cfg-aviso').textContent = 'Versão ' + (CONF.versao || 0) + (CONF.atualizadoEm ? ', alterada por ' + CONF.por + ' em ' + hhmm(new Date(CONF.atualizadoEm)) : '') + '. Segredos ficam cifrados no banco; aqui aparecem só os 4 últimos caracteres.' + (CONF.podeGuardarSegredos ? '' : ' Atenção: o agente está sem chave de criptografia (AGENTE_CHAVE) e não aceita segredos novos.');

  // BrowserStack
  const bs = (d.integracoes && d.integracoes.browserstack) || {};
  const bsUser = inp(bs.user), bsKey = secret(bs.key), bsRes = res();
  const ck = (v) => h('input', {type:'checkbox', checked: v ? true : null});
  const dp = bs.depuracao || {};
  const bsAppium = sel(bs.appiumVersion || '2.19.0', [['2.19.0','Appium 2.19.0'],['2.18.0','Appium 2.18.0'],['2.15.0','Appium 2.15.0'],['3.9.0','Appium 3.9.0'],['3.5.2','Appium 3.5.2']]);
  const dVideo = ck(dp.video !== false), dAppium = ck(dp.appiumLogs), dDevice = ck(dp.deviceLogs), dRede = ck(dp.networkLogs);
  const lbl = (c, t) => h('label', {style:'display:flex; gap:6px; align-items:center; margin:4px 0'}, c, h('span', {text:t}));
  const bsDados = () => ({user:bsUser.value.trim(), key:bsKey.value || bs.key || '', appiumVersion: bsAppium.value,
    depuracao:{video: dVideo.checked, appiumLogs: dAppium.checked, deviceLogs: dDevice.checked, networkLogs: dRede.checked}});
  $('#cfg-bs').replaceChildren(h('h2', {text:'BrowserStack'}), h('p', {class:'hint', style:'margin-top:-6px', text:'Credenciais usadas por todos os alvos do BrowserStack (App Automate e Automate).'}),
    fld('Usuário', bsUser), fld('Chave de acesso', bsKey, 'Deixe como está para manter a chave atual.'),
    fld('Versão do Appium no App Automate', bsAppium, 'Versão exata, da lista suportada pelo BrowserStack.'),
    h('h3', {text:'Evidências guardadas no BrowserStack'}),
    h('p', {class:'hint', text:'O que o agente digita e lê sai mascarado nos logs de texto. O log do Appium não pode ser mascarado, por isso fica desligado.'}),
    lbl(dVideo, 'Vídeo da sessão'), lbl(dAppium, 'Log do Appium (mostra o que foi digitado)'), lbl(dDevice, 'Logs do device'), lbl(dRede, 'Logs de rede (só para investigação)'),
    bar(h('button', {class:'btn primary small', type:'button', text:'Salvar', onclick:() => salvar('integracoes', {...(d.integracoes || {}), browserstack: bsDados()}, bsRes)}),
        h('button', {class:'btn small', type:'button', text:'Testar conexão', onclick: async () => {
          bsRes.textContent = 'Testando...';
          try {
            const r = await api('/api/integracoes/browserstack/testar', {method:'POST', body:JSON.stringify({user:bsUser.value.trim(), key:bsKey.value})});
            const f = (n, p) => p && p.erro ? n + ': ' + p.erro : n + ': ' + p.plano + ', ' + p.paralelosPermitidos + ' paralelos, ' + p.paralelosEmUso + ' em uso, ' + p.naFila + ' na fila';
            bsRes.textContent = 'Conectado.\n' + f('App Automate', r.appAutomate) + '\n' + f('Automate', r.automate);
          } catch (e){ bsRes.textContent = 'Falhou: ' + e.message; }
        }})), bsRes);

  // Envio do app
  const mobAlvos = Object.entries(d.alvos || {}).filter(([, t]) => t.tipo === 'appium' && t.appium && t.appium.browserstack).map(([id]) => [id, id]);
  const appUrl = inp('', {placeholder:'https://artefatos.interno/app-hml.apk'}), appFile = h('input', {type:'file', accept:'.apk,.aab,.ipa'}), appAlvo = sel(mobAlvos[0] ? mobAlvos[0][0] : '', [['', 'Só enviar'], ...mobAlvos]), appRes = res();
  $('#cfg-app').replaceChildren(h('h2', {text:'App de homologação no BrowserStack'}), h('p', {class:'hint', style:'margin-top:-6px', text:'Envie o APK/IPA e, se quiser, já aponte um alvo para ele.'}),
    fld('URL do artefato', appUrl), fld('Ou o arquivo', appFile), fld('Usar no alvo', appAlvo),
    bar(h('button', {class:'btn primary small', type:'button', text:'Enviar', onclick: async () => {
          appRes.textContent = 'Enviando...';
          try {
            let r;
            if (appFile.files[0]) r = await api('/api/integracoes/browserstack/apps?nome=' + encodeURIComponent(appFile.files[0].name) + (appAlvo.value ? '&alvo=' + appAlvo.value : ''), {method:'POST', headers:{'content-type':'application/octet-stream'}, body: appFile.files[0]});
            else r = await api('/api/integracoes/browserstack/apps', {method:'POST', body:JSON.stringify({url:appUrl.value.trim(), alvo:appAlvo.value || undefined})});
            appRes.textContent = 'Enviado: ' + r.appUrl + (r.alvo ? '\nO alvo ' + r.alvo + ' passa a usar este app.' : '');
            await carregarConfig();
          } catch (e){ appRes.textContent = 'Falhou: ' + e.message; }
        }}),
        h('button', {class:'btn small', type:'button', text:'Apps enviados', onclick: async () => {
          try { const a = await api('/api/integracoes/browserstack/apps'); appRes.textContent = a.length ? a.slice(0, 8).map(x => x.app_name + ' ' + (x.app_version || '') + '  ' + x.app_url + '  ' + x.uploaded_at + (x.alerta ? '  ⚠ ' + x.alerta : '')).join('\n') : 'Nenhum app enviado recentemente.'; }
          catch (e){ appRes.textContent = 'Falhou: ' + e.message; }
        }})), appRes);

  renderAlvos(d);

  // IA
  const ia = d.ia || {teto:{dailyUsd:5, monthlyUsd:100}}, an = ia.anthropic || {}, lo = ia.local || {};
  const iaUrl = inp(an.baseUrl || 'https://api.anthropic.com'), iaKey = secret(an.apiKey), iaHdr = sel(an.authHeader || 'x-api-key', [['x-api-key','x-api-key (API da Anthropic)'],['api-key','api-key (Foundry)'],['bearer','Bearer (Foundry com Entra)']]);
  const loUrl = inp(lo.baseUrl, {placeholder:'http://gpu-qa.interno:11434'}), loModel = inp(lo.modelo, {placeholder:'qwen2.5:7b-instruct'});
  const tDia = inp(ia.teto.dailyUsd, {type:'number', step:'0.5', min:'0'}), tMes = inp(ia.teto.monthlyUsd, {type:'number', step:'1', min:'0'});
  const off = h('input', {type:'checkbox', checked: ia.desligada ? true : null});
  const imgs = h('input', {type:'checkbox', checked: ia.permitirImagens ? true : null});
  const modoP = sel(ia.modoPadrao || 'economico', [['economico','Econômico: mapa e regras, IA só no desvio'],['ia_total','IA total: a IA decide cada passo (estilo DragonCrawl)']]);
  const tExec = inp(ia.tetoPorExecucaoUsd ?? 0.5, {type:'number', step:'0.05', min:'0'});
  const TASKS = [['nomear_tela','Dar nome a telas sem título'],['reconhecer_tela','Desempatar tela parecida'],['decidir_acao','Desvio no caminho'],['planejar','Planejar teste em PT-BR'],['explorar','Desatolar a exploração'],['asserir','Verificação em texto livre'],['conduzir','Conduzir o teste (modo IA total)']];
  const LADDERS = {local:[{provider:'local',model:'local'},{provider:'anthropic',model:'claude-haiku-5-5'}], haiku:[{provider:'anthropic',model:'claude-haiku-5-5'},{provider:'anthropic',model:'claude-sonnet-5-5'}], sonnet:[{provider:'anthropic',model:'claude-sonnet-5-5'}], opus:[{provider:'anthropic',model:'claude-opus-5-5'}]};
  const firstOf = (r) => !r || !r.length ? '' : r[0].provider === 'local' ? 'local' : /opus/.test(r[0].model) ? 'opus' : /sonnet/.test(r[0].model) ? 'sonnet' : 'haiku';
  const routeSel = TASKS.map(([k, n]) => [k, n, sel(firstOf((ia.rotas || {})[k]), [['', 'Padrão'],['local','Modelo local, depois Haiku'],['haiku','Haiku, depois Sonnet'],['sonnet','Sonnet'],['opus','Opus (caro)']])]);
  const iaRes = res();
  $('#cfg-ia').replaceChildren(h('h2', {text:'IA'}),
    fld('Endereço da API (Anthropic ou Microsoft Foundry)', iaUrl), fld('Chave', iaKey), fld('Autenticação', iaHdr),
    h('div', {class:'row'}, fld('Modelo local: endereço', loUrl), fld('Modelo local: nome', loModel)),
    h('div', {class:'row'}, fld('Teto por dia (US$)', tDia), fld('Teto por mês (US$)', tMes)),
    fld('Modo padrão dos testes', modoP, 'Cada pedido pode escolher o outro modo. No IA total, o que a IA percorre também alimenta o mapa.'),
    fld('Teto de IA por execução no modo IA total (US$)', tExec),
    h('label', {class:'switch'}, off, h('span', null, 'Desligar IA', h('span', {class:'why', text:'O agente segue só com mapa e regras.'}))),
    h('label', {class:'switch'}, imgs, h('span', null, 'Permitir capturas tarjadas', h('span', {class:'why', text:'Para a verificação visual. Saldo, CPF, nomes e campos saem em preto antes do envio. Depende da política de dados aprovada.'}))),
    h('h4', {style:'margin:12px 0 4px', text:'Primeiro degrau por tarefa'}),
    ...routeSel.map(([, n, s]) => h('label', {class:'switch', style:'justify-content:space-between'}, h('span', {text:n}), s)),
    bar(h('button', {class:'btn primary small', type:'button', text:'Salvar', onclick:() => {
          const rotas = {}; routeSel.forEach(([k, , s]) => { if (s.value) rotas[k] = LADDERS[s.value]; });
          salvar('ia', {...ia, anthropic: iaKey.value || an.apiKey ? {baseUrl:iaUrl.value.trim(), apiKey: iaKey.value || an.apiKey, authHeader: iaHdr.value} : undefined,
            local: loUrl.value.trim() ? {baseUrl:loUrl.value.trim(), modelo:loModel.value.trim()} : undefined,
            teto:{dailyUsd:+tDia.value, monthlyUsd:+tMes.value}, desligada: off.checked, permitirImagens: imgs.checked, rotas, modoPadrao: modoP.value, tetoPorExecucaoUsd: +tExec.value || 0.5}, iaRes);
        }}),
        h('button', {class:'btn small', type:'button', text:'Testar', onclick: async () => { iaRes.textContent = 'Testando...'; try { const r = await api('/api/integracoes/ia/testar', {method:'POST'}); iaRes.textContent = 'Respondeu "' + r.resposta + '" (' + r.tokens + ' tokens).'; } catch (e){ iaRes.textContent = 'Falhou: ' + e.message; } }})), iaRes);

  // Segurança
  const sg = d.seguranca || {fluxosLiberados:[]};
  const flows = (sg.fluxosLiberados || []).map(f => ({...f}));
  const extras = inp(sg.acoesBloqueadasExtras, {placeholder:'resgatar tudo|encerrar plano'});
  const apps = inp((sg.appsPermitidos || []).join(', '), {placeholder:'hml, homolog'}), prod = inp((sg.marcasProducao || []).join(', '), {placeholder:'^br\\.coop\\.ailos$'});
  const segRes = res(), flowBox = h('div');
  const drawFlows = () => flowBox.replaceChildren(...flows.map((f, i) => line('1fr 1.6fr 0.9fr auto',
    fld('Id', inp(f.id, {oninput:e => f.id = e.target.value.trim()})), fld('Descrição', inp(f.description, {oninput:e => f.description = e.target.value})),
    fld('Valor máx. (R$)', inp(f.maxAmountBrl, {type:'number', step:'0.01', min:'0.01', max:'10', oninput:e => f.maxAmountBrl = +e.target.value})),
    h('button', {class:'btn small danger', type:'button', text:'Remover', style:'margin-bottom:10px', onclick:() => { flows.splice(i, 1); drawFlows(); }}))));
  drawFlows();
  const list = (s) => s.split(',').map(x => x.trim()).filter(Boolean);
  $('#cfg-seg').replaceChildren(h('h2', {text:'Segurança'}), h('p', {class:'hint', style:'margin-top:-6px', text:'Confirmar, pagar, transferir agora e afins já são bloqueados sempre. Aqui você só amplia o bloqueio e define os fluxos que podem concluir, até R$ 10,00.'}),
    h('h4', {style:'margin:8px 0 4px', text:'Fluxos liberados para concluir'}), flowBox,
    h('button', {class:'btn small', type:'button', text:'Adicionar fluxo', onclick:() => { flows.push({id:'', description:'', maxAmountBrl:0.01}); drawFlows(); }}),
    fld('Bloquear também (expressão)', extras), fld('Apps/hosts de homologação aceitos', apps, 'Separe por vírgula. Expressões regulares.'), fld('Marcas de produção (aborta se aparecer)', prod),
    bar(h('button', {class:'btn primary small', type:'button', text:'Salvar', onclick:() => salvar('seguranca', {fluxosLiberados:flows, acoesBloqueadasExtras: extras.value.trim() || undefined, appsPermitidos:list(apps.value), marcasProducao:list(prod.value)}, segRes)})), segRes);

  // OTP
  const otp = d.otp || {tipo:'http'};
  const oTipo = sel(otp.tipo, [['http','API ou serviço HTTP'],['redis','Redis'],['comando','Comando']]), oUrl = inp(otp.url), oChave = inp(otp.chave || 'otp:{destinatario}'), oCmd = inp(otp.comando), oRes = res();
  $('#cfg-otp').replaceChildren(h('h2', {text:'SMS e código OTP'}), h('p', {class:'hint', style:'margin-top:-6px', text:'De onde o agente lê o código enviado por SMS em homologação. Só vale código chegado depois do pedido.'}),
    fld('Tipo', oTipo), fld('URL', oUrl, 'HTTP: recebe ?destinatario=&desde=. Redis: redis://host:6379.'), fld('Chave no Redis', oChave), fld('Comando', oCmd),
    bar(h('button', {class:'btn primary small', type:'button', text:'Salvar', onclick:() => salvar('otp', {tipo:oTipo.value, url:oUrl.value.trim() || undefined, chave:oChave.value.trim() || undefined, comando:oCmd.value.trim() || undefined}, oRes)})), oRes);

  // Massa
  const massa = Object.entries(d.massa || {}).map(([k, v]) => ({k, v}));
  const mBox = h('div'), mRes = res();
  const drawMassa = () => mBox.replaceChildren(...massa.map((m, i) => line('1fr 1.3fr auto',
    fld('Nome', inp(m.k, {oninput:e => m.k = e.target.value.trim()})), fld('Valor', (() => { const x = secret(m.v); x.addEventListener('input', e => m.v = e.target.value || m.v); return x; })()),
    h('button', {class:'btn small danger', type:'button', text:'Remover', style:'margin-bottom:10px', onclick:() => { massa.splice(i, 1); drawMassa(); }}))));
  drawMassa();
  $('#cfg-massa').replaceChildren(h('h2', {text:'Massa de teste'}), h('p', {class:'hint', style:'margin-top:-6px', text:'Dados da conta de homologação (cpf, senha, telefone, chave_pix, valor_minimo). Cifrados no banco e mascarados antes de qualquer IA.'}),
    mBox, bar(h('button', {class:'btn small', type:'button', text:'Adicionar dado', onclick:() => { massa.push({k:'', v:''}); drawMassa(); }}),
      h('button', {class:'btn primary small', type:'button', text:'Salvar', onclick:() => salvar('massa', Object.fromEntries(massa.filter(m => m.k).map(m => [m.k, m.v])), mRes)})), mRes);

  // Código do app (E17): repositório só leitura para o mapeamento pelo código
  const cg = d.codigo || {tipo:'git'};
  const cgTipo = sel(cg.tipo || 'git', [['git', 'Repositório git (Azure Repos ou GitHub)'], ['local', 'Pasta na máquina do agente']]);
  const cgUrl = inp(cg.url, {placeholder:'https://dev.azure.com/org/projeto/_git/app-flutter'}), cgBranch = inp(cg.branch, {placeholder:'release/hml'}), cgUser = inp(cg.usuario, {placeholder:'vazio no Azure Repos; x-access-token no GitHub'});
  const cgTok = secret(cg.token), cgPasta = inp(cg.pastaApp, {placeholder:'app (onde está o pubspec.yaml)'}), cgCam = inp(cg.caminho, {placeholder:'/srv/checkout/app-flutter'}), cgRes = res();
  const cgGit = h('div', null, fld('URL do repositório', cgUrl), h('div', {class:'row'}, fld('Branch ou tag do build de homologação', cgBranch), fld('Usuário', cgUser)), fld('Token só leitura', cgTok, 'Permissão de leitura de código. Fica cifrado e nunca vai na URL.'));
  const cgLocal = h('div', null, fld('Pasta do checkout', cgCam, 'O pipeline faz o checkout; o agente só lê.'));
  const cgShow = () => { cgGit.style.display = cgTipo.value === 'git' ? '' : 'none'; cgLocal.style.display = cgTipo.value === 'local' ? '' : 'none'; };
  cgTipo.addEventListener('change', cgShow); cgShow();
  $('#cfg-codigo').replaceChildren(h('h2', {text:'Código do app'}),
    h('p', {class:'hint', style:'margin-top:-6px', text:'O agente lê o código do app Flutter para mapear telas, rotas e regras de campo. A leitura roda dentro da rede: nenhum trecho de código vai para a IA.'}),
    fld('Origem', cgTipo), cgGit, cgLocal, fld('Subpasta do app', cgPasta),
    bar(h('button', {class:'btn primary small', type:'button', text:'Salvar', onclick:() => salvar('codigo', cgTipo.value === 'git'
          ? {tipo:'git', url:cgUrl.value.trim(), branch:cgBranch.value.trim() || undefined, usuario:cgUser.value.trim() || undefined, token: cgTok.value || cg.token || undefined, pastaApp:cgPasta.value.trim() || undefined}
          : {tipo:'local', caminho:cgCam.value.trim(), pastaApp:cgPasta.value.trim() || undefined}, cgRes)}),
        h('button', {class:'btn small', type:'button', text:'Ler o código agora', onclick: async () => { try { const r = await api('/api/codigo/analisar', {method:'POST', body:'{}'}); cgRes.textContent = r.id + ' na fila. O resultado aparece em Conhecimento.'; await recarregar(); } catch (e){ cgRes.textContent = 'Não foi: ' + e.message; } }})), cgRes);

  // Azure Boards e Teams
  const ado = d.azureBoards || {}, teams = d.teams || {};
  const aOrg = inp(ado.organizacao), aProj = inp(ado.projeto), aPat = secret(ado.pat), aArea = inp(ado.areaPath), tHook = secret(teams.webhook), adoRes = res();
  $('#cfg-ado').replaceChildren(h('h2', {text:'Azure Boards e Teams'}),
    h('div', {class:'row'}, fld('Organização', aOrg), fld('Projeto', aProj)), fld('Token (PAT)', aPat), fld('Área dos bugs', aArea), fld('Webhook do Teams', tHook, 'Alertas de orçamento em 80% e 100%.'),
    bar(h('button', {class:'btn primary small', type:'button', text:'Salvar', onclick: async () => {
          if (aOrg.value.trim()) await salvar('azureBoards', {organizacao:aOrg.value.trim(), projeto:aProj.value.trim(), pat: aPat.value || ado.pat || '', areaPath: aArea.value.trim() || undefined}, adoRes);
          if (tHook.value || teams.webhook) await salvar('teams', {webhook: tHook.value || teams.webhook}, adoRes);
        }}),
        h('button', {class:'btn small', type:'button', text:'Testar Teams', onclick: async () => { try { await api('/api/integracoes/teams/testar', {method:'POST'}); adoRes.textContent = 'Mensagem enviada ao Teams.'; } catch (e){ adoRes.textContent = 'Falhou: ' + e.message; } }})), adoRes);

  // Custos de device
  const cu = d.custos || {devices:{}};
  const orc = inp(cu.orcamentoMensalUsd, {type:'number', min:'0'}), cam = inp(cu.cambio, {type:'number', step:'0.01'}), cuRes = res();
  const devRows = Object.keys(d.alvos || {}).map(id => { const r = (cu.devices || {})[id] || {}; return {id, mensal: inp(r.monthlyPerParallel, {type:'number', placeholder:'plano/mês'}), par: inp(r.parallels, {type:'number', placeholder:'paralelos'}), min: inp(r.perMinute, {type:'number', step:'0.0001', placeholder:'ou US$/min'})}; });
  $('#cfg-custos').replaceChildren(h('h2', {text:'Custos de device e orçamento'}),
    h('div', {class:'row'}, fld('Orçamento mensal (US$)', orc), fld('Câmbio (R$ por US$)', cam)),
    ...devRows.map(r => line('minmax(90px,0.8fr) 1fr 0.7fr 0.9fr', h('b', {text:r.id, style:'margin-bottom:14px; overflow-wrap:anywhere'}), fld('Plano por paralelo', r.mensal), fld('Paralelos', r.par), fld('Por minuto', r.min))),
    bar(h('button', {class:'btn primary small', type:'button', text:'Salvar', onclick:() => {
      const devices = {}; devRows.forEach(r => { if (r.min.value) devices[r.id] = {perMinute:+r.min.value}; else if (r.mensal.value) devices[r.id] = {monthlyPerParallel:+r.mensal.value, parallels:+(r.par.value || 1), usableMinutesPerParallel:6336}; });
      salvar('custos', {devices, orcamentoMensalUsd: +orc.value || undefined, cambio: +cam.value || undefined}, cuRes);
    }})), cuRes);

  // Usuários
  const users = (d.usuarios || []).map(u => ({...u}));
  const uBox = h('div'), uRes = res();
  const drawUsers = () => uBox.replaceChildren(...users.map((u, i) => line('1.2fr 1fr auto auto auto',
    fld('Nome', inp(u.nome, {oninput:e => u.nome = e.target.value})), fld('Perfil', (() => { const s = sel(u.perfil, [['leitor','Leitor'],['qa','QA'],['admin','Administrador']]); s.addEventListener('change', e => u.perfil = e.target.value); return s; })()),
    h('span', {class:'hint', style:'margin-bottom:14px; white-space:nowrap', text: u.token ? u.token : 'novo token'}),
    h('button', {class:'btn small', type:'button', text:'Novo token', style:'margin-bottom:10px', onclick:() => { u.token = ''; drawUsers(); }}),
    h('button', {class:'btn small danger', type:'button', text:'Remover', style:'margin-bottom:10px', onclick:() => { users.splice(i, 1); drawUsers(); }}))));
  drawUsers();
  $('#cfg-users').replaceChildren(h('h2', {text:'Usuários do painel'}), h('p', {class:'hint', style:'margin-top:-6px', text:'Leitor vê; QA pede testes e importa CSV; administrador altera configurações. Com Entra ID no App Service, os papéis Agente.QA e Agente.Admin valem também.'}),
    uBox, bar(h('button', {class:'btn small', type:'button', text:'Adicionar usuário', onclick:() => { users.push({nome:'', perfil:'qa', token:''}); drawUsers(); }}),
      h('button', {class:'btn primary small', type:'button', text:'Salvar', onclick:() => salvar('usuarios', users.map(u => ({nome:u.nome, perfil:u.perfil, token:u.token || undefined})), uRes)})), uRes);

  // Histórico
  api('/api/configuracoes/historico').then(hist => {
    $('#cfg-hist').replaceChildren(h('h2', {text:'Histórico de alterações'}), hist.length ? h('div', {class:'tw'}, h('table', null, h('tbody', null, hist.slice(0, 15).map(v => h('tr', null, h('td', {text:'v' + v.versao}), h('td', {text:v.secao || ''}), h('td', {text:v.por}), h('td', {class:'n', text:hhmm(new Date(v.atualizadoEm))})))))) : h('p', {class:'hint', text:'Sem alterações ainda.'}));
  }).catch(() => {});
}

function renderAlvos(d){
  const alvos = JSON.parse(JSON.stringify(d.alvos || {}));
  const box = $('#cfg-alvos'), msg = res();
  let editing = null;
  const onde = t => t.tipo === 'playwright' ? (t.playwright && t.playwright.browserstack ? 'BrowserStack Automate' : 'Chrome local') : (t.appium && t.appium.browserstack ? 'BrowserStack App Automate' : 'Device local');
  const plat = t => t.tipo === 'playwright' ? 'Web' : (t.appium && t.appium.platform === 'ios' ? 'iOS' : 'Android');
  const what = t => t.tipo === 'playwright' ? (t.playwright && t.playwright.url) : (t.appium && (t.appium.app || t.appium.appId));
  const dev = t => t.tipo === 'playwright' ? ((t.playwright && t.playwright.browserstack && t.playwright.browserstack.caps && t.playwright.browserstack.caps.browser) || 'chrome') : (t.appium && ((t.appium.browserstack && t.appium.browserstack.device) || t.appium.deviceName || t.appium.udid || ''));
  function form(){
    if (!editing) return h('div');
    const t = editing.t; t.appium = t.appium || {platform:'android'}; t.playwright = t.playwright || {};
    const id = inp(editing.id, {placeholder:'bs-android'}), tipo = sel(t.tipo || 'appium', [['appium','App (Appium)'],['playwright','Web (Playwright)']]);
    const isBs = !!(t.tipo === 'playwright' ? t.playwright.browserstack : t.appium.browserstack);
    const where = sel(isBs ? 'bs' : 'local', [['bs','BrowserStack'],['local','Local']]);
    const pf = sel(t.appium.platform || 'android', [['android','Android'],['ios','iOS']]);
    const appId = inp(t.appium.appId, {placeholder:'br.coop.ailos.hml'}), app = inp(t.appium.app, {placeholder:'bs://... ou caminho do .apk'}), act = inp(t.appium.appActivity, {placeholder:'.MainActivity'});
    const bsb = t.appium.browserstack || {};
    const device = inp(bsb.device || t.appium.deviceName, {placeholder:'Samsung Galaxy S23', list:'bs-devices'}), osv = inp(bsb.osVersion || t.appium.platformVersion, {placeholder:'14.0'});
    const appium = inp(t.appium.appiumUrl, {placeholder:'http://127.0.0.1:4723'}), udid = inp(t.appium.udid);
    const url = inp(t.playwright.url, {placeholder:'https://sistema-hml.ailos.coop.br/'}), browser = inp((t.playwright.browserstack && t.playwright.browserstack.caps && t.playwright.browserstack.caps.browser) || 'chrome'), exe = inp(t.playwright.executablePath, {placeholder:'/usr/bin/google-chrome'});
    const dl = h('datalist', {id:'bs-devices'});
    const mob = h('div', null, h('div', {class:'row'}, fld('Plataforma', pf), fld('Pacote/bundle', appId), fld('Activity (Android)', act)), fld('App', app, 'No BrowserStack, use o bs:// do envio ao lado.'),
      h('div', {class:'row'}, fld('Device', device), fld('Versão do sistema', osv)), h('div', {class:'row'}, fld('Appium local', appium), fld('UDID (iPhone local)', udid)),
      h('button', {class:'btn small', type:'button', text:'Carregar devices do BrowserStack', onclick: async () => { try { const ds = await api('/api/integracoes/browserstack/devices'); dl.replaceChildren(...ds.filter(x => x.os === pf.value).map(x => h('option', {value:x.device, label:x.device + ' (' + x.os_version + ')'}))); toast(ds.length + ' devices disponíveis.'); } catch (e){ toast(e.message); } }}), dl);
    const web = h('div', null, fld('URL do sistema', url), h('div', {class:'row'}, fld('Navegador (BrowserStack)', browser), fld('Chrome local', exe)));
    const sync = () => { mob.style.display = tipo.value === 'appium' ? '' : 'none'; web.style.display = tipo.value === 'playwright' ? '' : 'none'; };
    tipo.addEventListener('change', sync); sync();
    return h('div', {style:'border-top:1px solid var(--rule-2); margin-top:12px; padding-top:12px'},
      h('div', {class:'row'}, fld('Nome do alvo', id), fld('Tipo', tipo), fld('Onde roda', where)), mob, web,
      bar(h('button', {class:'btn primary small', type:'button', text:'Salvar alvo', onclick:() => {
        const nid = id.value.trim(); if (!nid){ msg.textContent = 'Dê um nome ao alvo.'; return; }
        const n = tipo.value === 'appium'
          ? {tipo:'appium', appium:{platform:pf.value, appId:appId.value.trim(), app:app.value.trim() || undefined, appActivity:act.value.trim() || undefined, appiumUrl:appium.value.trim() || undefined, udid:udid.value.trim() || undefined,
              deviceName: where.value === 'local' ? device.value.trim() || undefined : undefined, platformVersion: where.value === 'local' ? osv.value.trim() || undefined : undefined,
              browserstack: where.value === 'bs' ? {device:device.value.trim(), osVersion:osv.value.trim()} : undefined}}
          : {tipo:'playwright', playwright:{url:url.value.trim(), executablePath: where.value === 'local' ? exe.value.trim() || undefined : undefined, browserstack: where.value === 'bs' ? {caps:{browser:browser.value.trim() || 'chrome', os:'Windows', os_version:'11'}} : undefined}};
        if (editing.id && editing.id !== nid) delete alvos[editing.id];
        alvos[nid] = n; editing = null;
        salvar('alvos', alvos, msg);
      }}), h('button', {class:'btn small', type:'button', text:'Cancelar', onclick:() => { editing = null; draw(); }})));
  }
  function draw(){
    box.replaceChildren(h('h2', {text:'Alvos de execução'}), h('p', {class:'hint', style:'margin-top:-6px', text:'Onde o agente roda: devices do BrowserStack, celulares conectados por USB, navegadores. Os pedidos escolhem um destes alvos.'}),
      h('div', {class:'tw'}, h('table', null, h('thead', null, h('tr', null, ['Alvo','Plataforma','Onde','App ou URL','Device',''].map(x => h('th', {text:x})))),
        h('tbody', null, Object.entries(alvos).map(([id, t]) => h('tr', null, h('td', null, h('b', {text:id})), h('td', {text:plat(t)}), h('td', {text:onde(t)}), h('td', null, h('code', {text:what(t) || '–'})), h('td', {text:dev(t) || '–'}),
          h('td', null, bar(h('button', {class:'btn small', type:'button', text:'Editar', onclick:() => { editing = {id, t:JSON.parse(JSON.stringify(t))}; draw(); }}),
            h('button', {class:'btn small danger', type:'button', text:'Remover', onclick:() => { if (confirm('Remover o alvo ' + id + '?')){ delete alvos[id]; salvar('alvos', alvos, msg); } }})))))))),
      bar(h('button', {class:'btn small', type:'button', text:'Novo alvo', onclick:() => { editing = {id:'', t:{tipo:'appium', appium:{platform:'android', browserstack:{}}}}; draw(); }})), form(), msg);
  }
  draw();
}
`;
