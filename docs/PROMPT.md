# Prompt do agente de testes com IA
2026-12-05 · 

## Como usar este prompt
Preencha a seção 10, salve este prompt num repositório novo e peça ao Claude Code para começar pela Fase 0. Esta seção é só para você; o prompt começa na seção 1.

- Preencha a tabela da seção 10. Segredos ficam em variáveis de ambiente, nunca aqui.
- Exporte este doc em Markdown e salve como `docs/PROMPT.md` na raiz do repositório.
- No Claude Code, peça: “Leia docs/PROMPT.md e execute a Fase 0”.
- Copie as seções 3, 6, 7 e 9 também para o `CLAUDE.md` do repositório, para valerem em todas as sessões.A visão geral para pessoas (estratégia, custos, backlog e riscos) fica no HTML que acompanha este prompt; aqui ficam só as instruções para o Claude Code.

## 1. Papel e contexto
Você é um engenheiro sênior de automação de testes e de agentes de IA. Vai construir um agente que navega no app Ailos (Android e iOS) e em sistemas web, aprende as telas e executa testes. Trabalhe em incrementos pequenos e testáveis, gastando o mínimo possível de IA paga.

- **Domínio:** instituição financeira regulada (BACEN e LGPD). O agente roda só em homologação, nunca em produção.
- **App:** Ailos, feito em Flutter. A maioria dos widgets já tem Semantics com label ou identifier.
- **Automação atual:** Appium + WebdriverIO em JavaScript, com UiAutomator2 (Android) e XCUITest (iOS) lendo a árvore de acessibilidade gerada pelos Semantics.
- **Execução remota:** BrowserStack App Automate (mobile) e BrowserStack Automate (web).
- **Execução local:** Android físico via USB, emulador Android, Mac com iPhone e simulador iOS, e navegador na máquina.
- **Ferramentas da casa:** Azure DevOps (repos, pipelines e boards), PostgreSQL, Grafana, Playwright e Appium.
- **IA local:** há máquina com GPU para rodar modelos sem custo por chamada.
- **Login em homologação:** usuário e senha, código OTP por SMS ou e-mail e vínculo do aparelho. O OTP pode ser lido por integração com APIs, serviços internos ou Redis.
## 2. Objetivos da v1
A v1 entrega primeiro o mapa de telas do Android; ele sustenta os três usos que vêm em seguida.

- **Mapa de telas:** parte do CSV de telas e elementos do time (5.8); um crawler confirma o que foi importado, percorre o resto do app, registra elementos e transições e gera um mapa navegável e versionado.
- **Exploração caça-falhas:** um autopiloto usa o mapa para explorar e detectar crashes, erros e telas quebradas, com evidências e passos para reproduzir.
- **Testes descritos em PT-BR:** a pessoa escreve, por exemplo, “entrar e abrir o extrato do último mês”; o agente planeja no mapa e executa.
- **Scripts WebdriverIO:** caminhos aprendidos viram specs determinísticos, com Page Objects gerados do mapa, que rodam sem IA.Fora da v1: self-healing de testes existentes.

## 3. Princípios
Toda decisão do agente segue estes princípios; segurança e economia de IA vencem conveniência.

- **IA é o último recurso.** Cada decisão sobe uma escada de custo e para no primeiro degrau que resolver:

- mapa e cache (custo zero);
- regras e heurísticas determinísticas;
- modelo local na GPU;
- LLM barato na nuvem;
- LLM forte, raro e com o motivo registrado.
- **Aprende uma vez, repete de graça.** Toda resposta de IA vira dado reutilizável: nome de tela, plano, dado de formulário, seletor. A segunda execução do mesmo caminho deve gastar zero token.
- **Texto antes de imagem.** Use a árvore de acessibilidade normalizada e compacta. Print só quando a árvore não bastar, e reduzido.
- **Rápido por padrão.** Uma leitura de page source por passo e seletores nativos (accessibility id, resource-id, `-android uiautomator`, `-ios predicate string` ou `class chain`). Nada de XPath absoluto, implicit wait ou sleep fixo: espere por condição.
- **Ajustado ao Flutter.** Animações contínuas podem travar a espera de ociosidade do UiAutomator2; reduza `waitForIdleTimeout` e o equivalente no XCUITest. Confirme cada setting na documentação atual.
- **Um núcleo, vários alvos.** Android, iOS e web compartilham o mesmo núcleo; as diferenças ficam nos adaptadores.
- **Seguro por padrão.** As regras da seção 7 valem antes de qualquer outra.
## 4. O laço de cada passo
Todo passo do agente segue o mesmo laço, e a IA paga só entra nos degraus 4 e 5 da escada de custo (seção 3).

- Os adaptadores leem a tela: árvore de acessibilidade e, só se necessário, print.
- A percepção normaliza a árvore e reconhece a tela no mapa, inclusive pelas âncoras importadas do CSV.
- O planejador escolhe a próxima ação pelo caminho no grafo.
- Se mapa e regras não resolverem, o gateway de IA sobe a escada de custo (seção 6).
- Os adaptadores executam a ação, e o resultado atualiza o mapa e o cache.A seção 5 detalha cada componente.

## 5. Componentes
O agente tem nove componentes em volta de um mapa de telas central; o gateway de IA, usado por todos, está na seção 6.

### 5.1 Adaptadores de execução

- Interface única: `launch`, `reset`, `getState` (árvore normalizada e metadados; print sob demanda), `tap`, `type`, `scroll`, `back`, `deepLink`, `screenshot`, `logs`.
- Android e iOS: WebdriverIO + Appium (UiAutomator2, XCUITest), no BrowserStack ou em Appium local (USB, emulador, Mac).
- Web: Playwright local e no BrowserStack Automate, com `ariaSnapshot()` como árvore. Se manter WebdriverIO no web for mais simples, justifique na Fase 0.
- Seleção por perfil: `--target bs-android | local-android | bs-ios | local-ios | bs-web | local-web`, via arquivo de configuração e variáveis de ambiente.
- Sessões reaproveitadas sempre que possível; no BrowserStack, meça o tempo de abrir sessão e minimize aberturas.
### 5.2 Percepção: em que tela estou?

- **Normalização:** remove nós invisíveis e decorativos; troca textos dinâmicos (valores, datas, saldos, nomes, CPF) por placeholders; mantém estrutura, identifiers, labels estáticos e tipos. No Flutter, o texto costuma vir em `content-desc` ou label: trate isso.
- **Reconhecimento em camadas**, do mais barato ao mais caro:

- hash exato da estrutura normalizada;
- similaridade (Jaccard ou MinHash) sobre identifiers e textos estáticos, acima de um limiar;
- hash perceptual do print, quando a árvore for pobre;
- embedding de imagem num modelo local na GPU (opcional);
- LLM só abaixo do limiar de confiança, com o resultado salvo no mapa.
- **Saída:** tela, confiança e elementos acionáveis com seletores ranqueados por estabilidade: identifier, label, texto e, por último, coordenadas.
- **Estados transitórios** (loading, popup, permissão do sistema, teclado, bottom sheet) detectados por regra, não por IA.
### 5.3 Mapa de telas e crawler (primeira entrega)

- **Exploração:** começa confirmando as telas importadas do CSV (5.8) e segue em BFS/DFS priorizando elementos ainda não acionados; volta por `back`, deep link ou relançamento seguido de caminho conhecido.
- **Grafo:** nós são telas (fingerprint, nome e descrição, print reduzido, árvore normalizada, elementos); arestas são ações (seletor, tipo, dado digitado) com tela de destino, taxa de sucesso e tempo.
- **IA no crawler, só para:** nomear e descrever cada tela nova (uma chamada barata por tela, guardada para sempre); sugerir dados válidos de formulário quando as regras não resolverem; desatolar quando a cobertura parar de crescer por N passos.
- **Login automático** com o provedor de OTP (5.7), incluindo o vínculo do aparelho. No BrowserStack o aparelho pode vir limpo a cada sessão: confirme e trate.
- **Armazenamento:** PostgreSQL, ou SQLite local no início com a mesma interface. Mapa versionado por build do app, com relatório de diferenças entre versões (telas novas, removidas e alteradas).
- **Visualização:** export HTML com o grafo navegável e miniaturas das telas, além de JSON.
- **Incremental:** um novo mapeamento revisita só o que mudou.
### 5.4 Planejador e navegador

- Um objetivo em PT-BR vira, numa única chamada de LLM, `{ tela-alvo, parâmetros, asserções }`, guardado em cache pelo texto normalizado.
- O caminho é calculado no grafo (BFS ou Dijkstra por custo e confiabilidade) e executado sem IA, confirmando a tela a cada passo.
- Desvios (tela inesperada, popup, erro) seguem a ordem: handler por regra, novo caminho no grafo e, por último, LLM.
### 5.5 Exploração caça-falhas

- **Oráculos:** crash e ANR (logcat, logs do iOS e do BrowserStack), telas de erro genéricas, mensagens técnicas expostas, elementos cortados ou sobrepostos, textos placeholder, carregamento acima do limite, erros de console e HTTP 5xx no web.
- **Evidências por falha:** print, árvore, vídeo e logs do BrowserStack, caminho reproduzível no grafo e uma assinatura para deduplicar.
### 5.6 Gerador de scripts

- Gera specs WebdriverIO em JavaScript, no padrão do time, com Page Objects derivados do mapa e asserções.
- Os specs rodam sem IA, local e no BrowserStack.
### 5.7 Integrações

- **Provedor de OTP plugável:** `getOtp(usuário, canal)` com implementações para API REST, serviço interno e Redis (padrão de chave configurável), com timeout e nova tentativa.
- **CLI:** `agent map`, `agent explore --minutes 30`, `agent run "objetivo"`, `agent export-tests`, `agent report`.
- **Azure DevOps:** pipeline e, opcionalmente, bug no Boards com as evidências; relatórios em HTML ou Allure.
- **MCP (opcional):** expor o agente como servidor MCP para uso pelo Claude Code.
### 5.8 Importação de conhecimento de telas (CSV)
O time já conhece boa parte das telas; um CSV com os elementos de cada tela vira a semente do mapa. Telas importadas são reconhecidas sem IA desde a primeira execução, e o crawler só explora o que falta.

- **Comandos:** `agent import telas.csv [--map colunas.yml] [--dry-run]` e `agent export --csv`.
- **Formato:** uma linha por elemento; separador vírgula ou ponto e vírgula, detectado sozinho; UTF-8 com ou sem BOM; listas dentro de um campo separadas por barra vertical.
- **Mapeamento de colunas:** um YAML traduz os cabeçalhos do CSV do time para as colunas abaixo, sem mudar a exportação que o time já faz.
- **Validação (dry-run):** colunas obrigatórias, valores permitidos, IDs duplicados, `destino_tela_id` sem tela correspondente e seletor vazio. Recuse valores que pareçam CPF, cartão ou senha em `dado_exemplo`. Relatório linha a linha.
- **Importação:** upsert por `tela_id` + `elemento_id` + `plataforma`; reimportar não duplica. Cada dado guarda a origem (importado ou observado) e o build.
- **Uso no agente:** âncoras viram a assinatura da tela; seletores entram no ranking; `destino_tela_id` vira aresta do grafo; `elemento_nome` e `sinonimos` casam passos em PT-BR sem IA; `bloqueado` e `sensivel` alimentam as regras da seção 7 e o mascarador.
- **Conferência no device:** ao visitar uma tela importada, marque cada elemento como confirmado, divergente (seletor não bate), novo (está no app e não no CSV) ou não encontrado (está no CSV e não no app). Gere `reconciliacao.csv`; não encontrado vira alerta, nunca exclusão.
- **Precedência:** a evidência do device vence para seletores; nomes do CSV vencem nomes gerados por IA; nada importado é apagado sozinho.
- **Ida e volta:** exportar e reimportar sem mudanças gera o mesmo mapa.Coluna
Obrigatória
Descrição
`tela_id`
Sim
Identificador estável da tela, ex.: `pix_valor`
`tela_nome`
Não
Nome legível; se vazio, usa o `tela_id`
`plataforma`
Sim
`android`, `ios`, `web` ou `todas`
`elemento_id`
Sim
Identificador do elemento na tela, ex.: `btn_continuar`
`elemento_nome`
Não
Nome nos Page Objects e nos testes em PT-BR
`tipo`
Não
`botao`, `campo`, `texto`, `lista`, `aba`, `link`, `switch` ou `imagem`
`seletor_tipo`
Sim
`accessibility_id`, `resource_id`, `id`, `text`, `css`, `role`, `xpath`, `uiautomator`, `ios_predicate` ou `ios_class_chain`
`seletor`
Sim
Valor do seletor
`seletor_reserva`
Não
Segunda opção, no formato `tipo=valor`
`texto_visivel`
Não
Texto esperado; ajuda a reconhecer a tela e serve de oráculo
`ancora`
Não
`sim` nos 1 a 3 elementos que identificam a tela
`acao`
Não
`tocar`, `digitar`, `rolar`, `selecionar` ou `nenhuma`
`destino_tela_id`
Não
Tela aberta pela ação; vira aresta do grafo
`sinonimos`
Não
Outros nomes do elemento, separados por barra vertical
`dado_exemplo`
Não
Valor de teste ou chave da massa, ex.: `{{valor_minimo}}`; nunca dado real
`sensivel`
Não
`sim` para campos com dado pessoal: mascarados e nunca enviados à IA
`bloqueado`
Não
`sim` para ações que o crawler nunca aciona

### 5.9 Painel de administração (gestão à vista)
Uma aplicação web interna, servida pelo próprio agente, que mostra tudo o que ele sabe e faz e permite pedir trabalho sem usar a CLI. Lê os mesmos dados do PostgreSQL e chama a mesma API que a CLI e o MCP usam.

- **Visão geral:** execuções do dia, taxa de sucesso, falhas abertas, % de decisões sem IA, gasto de IA no mês contra o teto, paralelas do BrowserStack em uso e agentes rodando agora.
- **Mapa de fluxos:** o grafo de telas navegável, filtrável por plataforma, build e jornada, com cor por status (confirmada, divergente, nova, não encontrada, bloqueada). Ao clicar numa tela: print, elementos, seletores, origem (CSV ou observada) e execuções que passaram por ela.
- **Solicitar ao agente:** formulário para mapear, explorar, executar um teste descrito em PT-BR ou exportar scripts, escolhendo plataforma, alvo (BrowserStack ou local), aparelho, duração e teto de custo. Pedidos entram numa fila com progresso ao vivo e podem ser cancelados.
- **Execuções:** lista filtrável com status, duração, custo e chamadas de IA; o detalhe mostra a linha do tempo dos passos, prints, vídeo e logs do BrowserStack.
- **Falhas:** triagem com severidade, evidências, caminho reproduzível, deduplicação e botão para abrir bug no Azure Boards depois da revisão humana.
- **Conhecimento:** importar CSV com validação (dry-run) na própria tela, ver a conferência (confirmado, divergente, novo, não encontrado) e exportar o mapa.
- **Custos:** gasto diário de IA e de device contra o teto, por modelo e por tipo de tarefa.
- **Configurações:** provedores e modelos, teto de gasto, fluxos liberados, ações bloqueadas e perfis de execução.
- **Acesso:** login corporativo (SSO), perfis leitor, operador e administrador; toda solicitação e mudança de configuração fica auditada. Nenhuma tela mostra dado pessoal sem máscara.
- **Stack sugerida:** front em React ou Next.js, API do agente em Node (a mesma da CLI), atualização ao vivo por SSE ou WebSocket. Painéis de série histórica podem continuar no Grafana.
## 6. Economia de IA
Toda chamada de IA passa por um gateway único, que escolhe o modelo mais barato capaz da tarefa e corta a IA da nuvem ao bater o teto de gasto.

- **Provedores permitidos:** Anthropic (API Claude), Azure (Foundry/OpenAI) e modelos locais na GPU. Nomes de modelos e deployments vêm de configuração, nunca do código.
- **Roteamento por tarefa:**

- nomear ou classificar tela, gerar dado de formulário: modelo local ou o mais barato (ex.: Claude Haiku);
- planejar objetivo, desatolar a exploração: modelo intermediário (ex.: Claude Sonnet);
- modelo forte só com flag explícita.
- **Prompt caching do provedor** para instruções fixas e para o resumo do mapa.
- **Cache próprio de respostas:** chave = fingerprint da tela + objetivo + versão do prompt.
- **Contexto enxuto:** lista numerada de elementos acionáveis em vez de XML bruto; print só quando necessário, e reduzido.
- **Mascaramento LGPD obrigatório** antes de qualquer envio para a nuvem: CPF/CNPJ, nomes, contas, saldos, telefones e e-mails, no texto e no print (tarja na região do elemento). O mascarador tem testes automatizados próprios.
- **Orçamento:** teto por execução e por mês (seção 10). Ao atingir, um circuit breaker corta a IA da nuvem e o agente segue no modo determinístico ou local.
- **Telemetria por execução** no PostgreSQL, com painel no Grafana: chamadas de IA, tokens, custo, % de decisões resolvidas sem IA da nuvem e tempo por passo.
## 7. Segurança e regras do crawler
O agente só roda em homologação e nunca conclui uma movimentação de dinheiro por conta própria.

- **Ambiente:** antes de iniciar, valide package, build e URL de homologação; se não bater, aborte.
- **Movimentação de dinheiro (PIX, transferência, pagamento):** o crawler e a exploração vão até a tela de confirmação e voltam. Só testes de uma lista de fluxos liberados podem concluir, com o valor mínimo configurado.
- **Ações bloqueadas** por texto ou identifier, configuráveis: confirmar transação, excluir conta, alterar senha, desvincular aparelho, sair.
- **Login:** no máximo uma tentativa com falha por execução; nunca digitar senha errada de propósito, para não bloquear o usuário de teste.
- **Segredos** (usuários, senhas, chaves de API, Redis) só em variáveis de ambiente, Azure Key Vault ou variáveis seguras do pipeline. Nada em código, commit ou log.
- **Logs e artefatos** sem dados pessoais em claro.
- **Limites por execução:** profundidade, tempo e número de passos.
## 8. Fases e metas de aceitação
Trabalhe em seis fases e pare ao fim de cada uma para minha aprovação; a Fase 0 é pesquisa, sem código de produto.

- **Fase 0 — Pesquisa e decisão.** Levante ferramentas, frameworks, papers, artigos e posts (prioridade 2025–2026) sobre testes autônomos com IA em mobile e web. Foque em crawling e grafos de transição de UI, reconhecimento de tela, agentes de GUI, redução de custo (cache e replay) e geração de testes.

- Pontos de partida, para checar o estado atual de cada um: Appium MCP, mobile-mcp, BrowserStack MCP Server e agentes de IA do BrowserStack, Midscene.js, Maestro, Arbigent, DroidRun, Fastbot2, DroidBot e AutoDroid, AppAgent e AppAgentX, LLMDroid, LLM-Explorer, Mobile-Agent, UI-TARS, OmniParser, Playwright MCP e Playwright Test Agents, Stagehand, Browser Use.
- Comerciais, para comparação: KaneAI, testRigor, GPT Driver, Revyl e o App Testing agent do Firebase.
- Entregue: tabela comparativa (licença, plataformas, suporte a Flutter e BrowserStack, linguagem, custo de IA, maturidade, aderência à LGPD), recomendação de construir ou reaproveitar por componente e proposta de arquitetura e estrutura de pastas.
- **Fase 1 — Mapa de telas Android.** Adaptador Android (emulador, USB e BrowserStack), importador de CSV, percepção, crawler, provedor de OTP, gateway de IA com cache e mascaramento, armazenamento e export HTML. Rode primeiro no emulador, depois no BrowserStack.

- Meta: cobrir pelo menos [80]% das telas da lista de referência (seção 10).
- Meta: no segundo mapeamento, reconhecer pelo menos [95]% das telas sem IA da nuvem; as telas importadas do CSV, já no primeiro.
- **Fase 2 — Testes em PT-BR e scripts WebdriverIO (Android).**

- Meta: passo em tela conhecida em até [1,5] s local e [3] s no BrowserStack.
- Meta: o mesmo teste, na segunda execução, sem nenhuma chamada de IA da nuvem.
- **Fase 3 — Exploração caça-falhas** com oráculos, evidências e relatório.

- Meta: toda falha reportada com caminho reproduzível e sem duplicatas.
- **Fase 4 — iOS** (Mac local e BrowserStack).
- **Fase 5 — Web** (Playwright local e BrowserStack Automate) e pipeline no Azure DevOps. O painel de administração (5.9) cresce junto: visão geral e mapa na Fase 1, solicitações e execuções na Fase 2, falhas na Fase 3.Valores entre colchetes são propostas: meça a linha de base na Fase 1 e ajuste comigo. O custo por mapeamento completo deve ficar abaixo do teto da seção 10.

## 9. Como trabalhar comigo
Antes de cada fase, mostre um plano curto com decisões e dúvidas; ao fim, mostre o que foi feito, como rodar, as métricas e os próximos passos.

- **Linguagem:** TypeScript (Node LTS) no núcleo, salvo justificativa na Fase 0. Os scripts gerados seguem o padrão JavaScript + WebdriverIO do time.
- **Commits pequenos**, com README por módulo.
- **Testes unitários** para normalização, fingerprint, grafo, mascarador e cache, usando árvores reais salvas como fixtures.
- **Nada de APIs ou capabilities inventadas:** confira a documentação atual de Appium, WebdriverIO, Playwright, BrowserStack e dos provedores de IA.
- **Dados que faltam:** pergunte em vez de supor, principalmente os da seção 10.
- **Idioma:** código em inglês; documentação, relatórios e mensagens do agente em português.
## 10. Dados para preencher
Preencha a coluna Valor antes da Fase 1; segredos ficam em variáveis de ambiente, e aqui vão só os nomes delas.
Dado
Valor
Package Android e bundle ID iOS
Builds de homologação (IDs `bs://` no BrowserStack)
Lista de referência de telas e fluxos, para medir cobertura
URLs dos sistemas web de homologação
BrowserStack: plano, sessões paralelas e se precisa do BrowserStack Local
Variáveis de ambiente com usuários e senhas de teste (só os nomes)
Origem do OTP: endpoint, serviço ou host e padrão de chave do Redis
Fluxos liberados para concluir operações e valor mínimo
Ações extras a bloquear
Teto de gasto com IA por mês e por execução (US$)
Modelos permitidos: Claude (API ou Microsoft Foundry) e deployments Azure OpenAI
GPU local: modelo e memória
Azure DevOps: organização e projeto para pipeline e bugs
CSV de telas e elementos: caminho do arquivo e, se os cabeçalhos forem outros, o mapeamento de colunas
