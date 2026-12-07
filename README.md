# PilotHQ

Seus testes no piloto automático.

O PilotHQ é o centro de comando do piloto automático de testes do seu app. O agente aprende as telas do app (Flutter, Android e iOS) e dos sistemas web, testa a partir de objetivos em português e caça falhas. Você diz o destino. O PilotHQ voa.

O mapa de telas é o centro de tudo. Cada decisão sobe uma escada de custo e para no primeiro degrau que resolver:

1. mapa e cache
2. regra
3. modelo local
4. Haiku
5. Sonnet

Em caminho conhecido, um teste não chama IA nenhuma. Os dados são mascarados antes de qualquer IA.

Roda em BrowserStack App Automate e Automate, em celular conectado por USB ou no Chrome local. Só em homologação.

O comando é `pilothq`. O nome antigo, `agente`, continua funcionando.

## Começar

O sistema e as configurações ficam no painel de gestão, gravados no banco do agente, versionados e auditados:

- alvos de execução (devices do BrowserStack, celulares USB, navegadores);
- credenciais do BrowserStack e envio do APK/IPA;
- chave e rotas da IA, com os tetos de gasto;
- provedor de OTP;
- massa de teste;
- fluxos liberados e ações bloqueadas;
- custos de device;
- Azure Boards e Teams;
- usuários.

Segredos ficam cifrados com AES-256-GCM. A tela mostra só os 4 últimos caracteres, e os tokens de usuário são guardados como hash.

O arquivo `agente.yaml` só diz onde está o banco e qual é a chave de criptografia:

```yaml
banco: postgres://agente:${PG_SENHA}@pg-qa.interno:5432/agente
chaveCriptografia: kv://kv-qa/agente-chave      # ou a variável AGENTE_CHAVE
```

```bash
npm ci && npm run build
node dist/cli.js painel                  # http://localhost:8787 → Configurações
```

Na primeira subida, o que estiver no `agente.yaml` (veja `agente.exemplo.yaml`) vai para o banco como ponto de partida. A partir daí, vale o painel. Para levar outro YAML ao banco, use `pilothq config importar arquivo.yaml`. Para ver a configuração atual, use `pilothq config mostrar`.

Pelo terminal (os pedidos também podem ser feitos no painel):

```bash
node dist/cli.js csv importar exemplos/modelo-telas.csv     # opcional: acelera o aprendizado
node dist/cli.js mapear --alvo bs-android --build 4.12.0
node dist/cli.js testar "Fazer Pix de R$ 0,01 para a chave teste@ailos.coop" --alvo bs-android
node dist/cli.js testar "Fazer Pix de R$ 0,01 até o comprovante" --alvo bs-android --fluxo pix_minimo --spec specs/
node dist/cli.js explorar --alvo bs-android --minutos 20
node dist/cli.js custos --dias 30
```

Para ver tudo funcionando sem o app real, use o app bancário de demonstração:

```bash
npm run demo     # app em http://localhost:4300
```

Depois aponte um alvo `playwright` para essa URL, com `otp: { tipo: http, url: http://localhost:4300/otp }` e a massa `cpf: 123.456.789-09`, `senha: '1357'`.

## Dois modos de execução

| | Econômico (padrão) | IA total (estilo DragonCrawl, da Uber) |
|---|---|---|
| Quem decide cada passo | Mapa e regras; IA só em tela desconhecida ou desvio | A IA, a cada passo, a partir da tela em texto, do objetivo e do histórico |
| Custo de IA | Zero em caminho conhecido | Uma chamada por passo, com teto por execução |
| Precisa de mapa | Sim (crawler ou CSV) | Não; o que a IA percorre entra no mapa e ensina o econômico |
| Melhor para | Regressão diária, pipeline, volume | Fluxos novos, telas que mudaram, exploração mais inteligente |

A escolha vale por pedido (painel, em Solicitar ao agente, ou `--modo ia_total` no terminal), e o modo padrão fica em Configurações › IA. Nos dois modos valem as mesmas travas:

- ações bloqueadas e fluxos liberados;
- aborto em produção;
- mascaramento: a IA recebe só os nomes dos dados (por exemplo "cpf"), nunca os valores.

No modo IA total, o agente também confere cada ação sugerida:

- corrige sugestão quase certa, como o texto do botão no lugar da chave;
- devolve à IA as sugestões inválidas;
- detecta ciclos;
- volta uma tela quando a IA insiste no erro;
- para no teto de custo da execução.

## Jornadas

As jornadas são gerenciadas na tela **Jornadas** do painel. Lá você cadastra, edita, exclui, importa (CSV, JSON ou YAML, para mesclar ou substituir a lista), exporta e executa.

Cada jornada tem:

- nome, descrição, criticidade e dono;
- uma regra de telas (palavras separadas por |, a barra vertical);
- telas escolhidas a dedo, que têm prioridade sobre a regra;
- os objetivos de teste em português. "Executar" coloca um pedido na fila para cada objetivo.

Depois de qualquer mudança, as telas do mapa são reatribuídas. Ao renomear uma jornada, o histórico de custos e de execuções acompanha o nome novo. A API fica em `/api/jornadas`.

## Teste real no BrowserStack

O kit em `exemplos/teste-real-browserstack/` roda o agente no app de exemplo do próprio BrowserStack (Wikipedia, Android) num Google Pixel 8 real. Ele:

1. confere as credenciais;
2. envia o app;
3. mapeia as telas;
4. explora em busca de falhas;
5. gera o mapa, o CSV de conhecimento e o custo.

```bash
BS_USER=... BS_KEY=... bash exemplos/teste-real-browserstack/rodar.sh       # Linux/macOS
$env:BS_USER="..."; $env:BS_KEY="..."; .\exemplos\teste-real-browserstack\rodar.ps1   # Windows
```

## Aprender com o código do app

O PilotHQ lê o repositório Flutter (Android e iOS) e cruza com o que viu no device: telas e rotas, navegação com o botão de cada ida, regras dos campos, telas só de uma plataforma e flavors. Telas do código que o agente ainda não alcançou ganham caminho sugerido e prioridade no crawler; validadores viram testes sugeridos; no PR do app, ele comenta as telas afetadas. A leitura é estática, sem IA, e o código não sai da rede.

```bash
pilothq codigo analisar --caminho ../app-ailos          # concilia com o mapa e ensina o agente
pilothq codigo diff --base origin/main --head HEAD      # telas afetadas por um PR
pilothq codigo lint --minimo 80                         # Keys/Semantics que faltam para o time do app
```

Detalhes no `docs/runbook.md`, seção "Código do app Flutter".

## Pedir testes de outros assistentes (MCP)

O PilotHQ tem um servidor MCP. Com ele, um assistente como o Claude Code pede testes em português, mapeamentos e explorações, e acompanha o resultado. O servidor fala com a API do painel usando o token do usuário: vale o mesmo controle de acesso (leitor só consulta; qa e admin pedem e cancelam), a mesma auditoria e as mesmas travas de segurança. O texto que volta ao assistente passa pelo mascarador.

```bash
claude mcp add --transport stdio --env PILOTHQ_TOKEN=<seu token do painel> pilothq -- node dist/cli.js mcp --url http://localhost:8787
```

Ferramentas: `listar_alvos`, `pedir_teste`, `pedir_exploracao`, `pedir_mapeamento`, `ver_pedido`, `cancelar_pedido`, `listar_execucoes` e `listar_falhas`.

## Como o agente decide

| Passo do laço | Como é feito | Arquivo |
|---|---|---|
| Ler a tela | Árvore de acessibilidade, sem screenshot: UiAutomator2 (Semantics do Flutter), XCUITest ou `ariaSnapshot` | `drivers/`, `perception/parse.ts` |
| Normalizar | Valores dinâmicos viram marcadores; teclado embaralhado vira 1 elemento; listas viram modelo | `perception/normalize.ts` |
| Transitórios | Carregando, permissão do sistema, biometria e novidades tratados por regra | `perception/transient.ts` |
| Reconhecer | Hash exato e âncoras do CSV, depois Jaccard, depois hash perceptual, depois LLM | `perception/recognizer.ts` |
| Decidir | Caminho mais curto no grafo; IA só em desvio desconhecido | `agent/objective.ts` |
| Segurança | Bloqueia confirmações; só fluxo liberado conclui, até o valor máximo; aborta em produção | `safety/policy.ts` |
| Custo | Cada centavo de IA e minuto de device ligado a execução, jornada e plataforma | `costs/ledger.ts` |

A IA passa toda pelo gateway (`ai/gateway.ts`). Antes de qualquer chamada, o gateway:

- mascara CPF, CNPJ, cartão, telefone, e-mail, valores, conta e dados da massa, e recusa o envio se ainda sobrar dado pessoal;
- consulta o cache de respostas e usa prompt caching;
- respeita o teto diário e mensal e abre o circuito quando o teto é atingido;
- guarda o prompt mascarado por 90 dias, para auditoria.

## Testes

```bash
npm test          # testes unitários
npm run e2e       # testes ponta a ponta no Chrome; pedem PostgreSQL e Redis locais
```

Os testes ponta a ponta usam o app de demonstração e cobrem:

- mapeamento de 16 telas sem IA;
- mapeamento incremental;
- Pix até a confirmação;
- parada de segurança fora de fluxo liberado e acima do valor;
- Pix mínimo concluído em fluxo liberado;
- spec Playwright gerado que roda sozinho;
- exploração que acha o erro de investimentos e o HTTP 500;
- CSV ida e volta;
- custos por jornada;
- API com perfis, fila e eventos SSE;
- configurações pelo painel: credenciais do BrowserStack testadas contra um simulador da API, envio do app que já aponta o alvo e segredos que nunca saem em claro;
- painel real no navegador;
- mapeamento pelo código Flutter (fixture em `test/fixtures/flutter-app`): conciliação com o mapa real, aprendizado, caminho para tela só do código, API, fila e painel, sem nenhuma chamada de IA;
- PostgreSQL;
- OTP via Redis.

`docs/teste-de-mesa.md` traz o teste de mesa feito antes do código. As lacunas G1 a G9 que ele encontrou estão todas resolvidas e cobertas por teste.

## O que falta para produção

- **Rodar contra o app Ailos real.** Os drivers Appium e BrowserStack estão prontos e têm testes unitários de seletores e capacidades, mas não foram executados num device daqui. Os primeiros passos são as histórias AGT-102, AGT-103, AGT-106 e AGT-701.
- **Ajustar os limiares de reconhecimento com telas reais** (`DEFAULT_RECOGNIZER`).
- **Usar SSO com Entra ID no App Service.** O código já lê os papéis `Agente.QA` e `Agente.Admin` com `AGENTE_CONFIA_EASYAUTH=1`. Ligue essa variável só com o painel atrás do Easy Auth do App Service: o PilotHQ confia no cabeçalho `x-ms-client-principal` sem conferir assinatura, porque quem o garante é a plataforma. Com o painel exposto direto, qualquer um forja esse cabeçalho e entra como admin.
- **Conferir os preços dos modelos na tabela da Anthropic ou do Foundry antes de usar** (`DEFAULT_PRICES`).
