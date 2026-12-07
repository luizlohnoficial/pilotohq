# PilotHQ

O centro de comando do piloto automático de testes de app. É um agente que aprende as telas do app Ailos (Flutter, Android e iOS) e dos sistemas web, testa a partir de objetivos em português e caça falhas, gastando o mínimo de IA paga. Roda só em homologação.

As seções de princípios, economia de IA, segurança e forma de trabalhar vêm do doc "Prompt do agente de testes com IA" (seções 3, 6, 7 e 9) e valem em todas as sessões.

## Princípios

Toda decisão do agente segue estes princípios. Segurança e economia de IA vencem conveniência.

- **IA é o último recurso.** Cada decisão sobe uma escada de custo e para no primeiro degrau que resolver:
  1. mapa e cache (custo zero);
  2. regras e heurísticas determinísticas;
  3. modelo local na GPU;
  4. LLM barato na nuvem;
  5. LLM forte, raro e com o motivo registrado.
- **Aprende uma vez, repete de graça.** Toda resposta de IA vira dado reutilizável: nome de tela, plano, dado de formulário, seletor. A segunda execução do mesmo caminho deve gastar zero token.
- **Texto antes de imagem.** Use a árvore de acessibilidade normalizada e compacta. Print só quando a árvore não bastar, e reduzido.
- **Rápido por padrão.** Uma leitura de page source por passo e seletores nativos (accessibility id, resource-id, `-android uiautomator`, `-ios predicate string` ou `class chain`). Nada de XPath absoluto, implicit wait ou sleep fixo: espere por condição.
- **Ajustado ao Flutter.** Animações contínuas podem travar a espera de ociosidade do UiAutomator2; reduza `waitForIdleTimeout` e o equivalente no XCUITest. Confirme cada setting na documentação atual.
- **Um núcleo, vários alvos.** Android, iOS e web compartilham o mesmo núcleo; as diferenças ficam nos adaptadores (`src/drivers/`).
- **Seguro por padrão.** As regras de segurança abaixo valem antes de qualquer outra.

## Economia de IA

Toda chamada de IA passa pelo gateway único (`src/ai/gateway.ts`), que escolhe o modelo mais barato capaz da tarefa e corta a IA da nuvem ao bater o teto de gasto.

- **Provedores permitidos:** Anthropic (API Claude), Azure (Foundry/OpenAI) e modelos locais na GPU. Nomes de modelos e deployments vêm de configuração, nunca do código.
- **Roteamento por tarefa:**
  - nomear ou classificar tela, gerar dado de formulário: modelo local ou o mais barato (ex.: Claude Haiku);
  - planejar objetivo, desatolar a exploração: modelo intermediário (ex.: Claude Sonnet);
  - modelo forte só com flag explícita.
- **Prompt caching do provedor** para instruções fixas e para o resumo do mapa.
- **Cache próprio de respostas:** chave = fingerprint da tela + objetivo + versão do prompt.
- **Contexto enxuto:** lista numerada de elementos acionáveis em vez de XML bruto; print só quando necessário, e reduzido.
- **Mascaramento LGPD obrigatório** antes de qualquer envio para a nuvem: CPF/CNPJ, nomes, contas, saldos, telefones e e-mails, no texto e no print (tarja na região do elemento). O mascarador (`src/ai/mask.ts`) tem testes automatizados próprios.
- **Orçamento:** teto por execução e por mês, definidos em Configurações › IA no painel. Ao atingir, um circuit breaker corta a IA da nuvem e o agente segue no modo determinístico ou local.
- **Telemetria por execução** no PostgreSQL, com painel no Grafana: chamadas de IA, tokens, custo, % de decisões resolvidas sem IA da nuvem e tempo por passo.

## Segurança e regras do crawler

O agente só roda em homologação e nunca conclui uma movimentação de dinheiro por conta própria. As regras ficam em `src/safety/policy.ts`.

- **Ambiente:** antes de iniciar, valide package, build e URL de homologação; se não bater, aborte.
- **Movimentação de dinheiro (Pix, transferência, pagamento):** o crawler e a exploração vão até a tela de confirmação e voltam. Só testes de uma lista de fluxos liberados podem concluir, com o valor mínimo configurado.
- **Ações bloqueadas** por texto ou identifier, configuráveis: confirmar transação, excluir conta, alterar senha, desvincular aparelho, sair.
- **Login:** no máximo uma tentativa com falha por execução; nunca digitar senha errada de propósito, para não bloquear o usuário de teste.
- **Segredos** (usuários, senhas, chaves de API, Redis) só em variáveis de ambiente, Azure Key Vault ou variáveis seguras do pipeline. Nada em código, commit ou log.
- **Logs e artefatos** sem dados pessoais em claro.
- **Limites por execução:** profundidade, tempo e número de passos.

## Como trabalhar

Antes de cada fase ou história grande, mostre um plano curto com decisões e dúvidas. Ao fim, mostre o que foi feito, como rodar, as métricas e os próximos passos.

- **Linguagem:** TypeScript (Node LTS) no núcleo. Os scripts gerados seguem o padrão JavaScript + WebdriverIO do time.
- **Commits pequenos**, com README por módulo.
- **Testes unitários** para normalização, fingerprint, grafo, mascarador e cache, usando árvores reais salvas como fixtures (`test/fixtures/`).
- **Nada de APIs ou capabilities inventadas:** confira a documentação atual de Appium, WebdriverIO, Playwright, BrowserStack e dos provedores de IA.
- **Dados que faltam:** pergunte em vez de supor (package e bundle ID, builds, URLs de homologação, origem do OTP, fluxos liberados, tetos de gasto, modelos permitidos).
- **Idioma:** documentação, relatórios, mensagens do agente e textos do painel em português. O código existente mistura inglês e português nos nomes: siga o padrão do arquivo que estiver editando.

## O projeto na prática

### Comandos

```bash
npm ci && npm run build
npm run lint                  # tsc sem emitir
npm test                      # testes unitários (vitest)
npm run e2e                   # ponta a ponta no Chrome; pede PostgreSQL e Redis locais
npm run demo                  # app bancário de demonstração em http://localhost:4300
node dist/cli.js --help       # CLI: pilothq <comando>; o nome antigo, agente, continua valendo
node dist/cli.js painel       # painel em http://localhost:8787
```

Os testes ponta a ponta esperam:

- PostgreSQL em `postgres://agente:agente@127.0.0.1:5432/agente_teste` (ou `AGENTE_PG`);
- Redis em `127.0.0.1:6379`;
- Chrome em `/usr/bin/google-chrome` (ou `CHROME_PATH`).

Para rodar sem PostgreSQL, o `banco` do `agente.yaml` pode ser uma pasta local (ex.: `.agente/dados`) ou `memory`.

### Onde fica cada coisa

| Pasta | O quê |
|---|---|
| `src/drivers/` | Adaptadores Appium (Android, iOS) e Playwright (web), com a interface única de driver |
| `src/perception/` | Leitura, normalização da árvore, transitórios e reconhecimento de tela em camadas |
| `src/map/` | Grafo de telas, versões por build e export HTML |
| `src/agent/` | Crawler, objetivos em PT-BR, explorador, modo IA total, caos e causa provável |
| `src/ai/` | Gateway de IA e mascarador |
| `src/safety/` | Ações bloqueadas, fluxos liberados e validação de ambiente |
| `src/server/` | API do painel, fila de pedidos e adaptação do HTML do painel (`panel-*.ts`) |
| `src/integrations/` | BrowserStack, Azure Boards e Teams, e o servidor MCP (`mcp.ts`) |
| `src/code/` | Leitura estática do código Flutter do app |
| `painel/index.html` | O painel. O servidor reescreve trechos dele na hora de servir (`src/server/panel-adapter.ts`): ao editar um trecho, confira se não é alvo de uma troca lá |

### Nomes que não mudam

A marca e o pacote são PilotHQ (`pilothq`), mas estes nomes de infraestrutura ficam como estão, para não quebrar o que já roda: as tabelas do banco (`agente_docs`), as variáveis `AGENTE_*`, o arquivo `agente.yaml`, o grupo de variáveis do pipeline (`agente-testes-ia`) e a tag `agente-ia` dos bugs no Azure Boards. Renomear qualquer um deles pede migração combinada antes.

### Marca

A voz, as cores e as fontes seguem o design system "PilotHQ" (artifact no claude.ai). O painel já usa os tokens dele. Textos em sentence case, frases curtas, sem emoji, e vocabulário de voo só com moderação e nunca em mensagens de erro, falha ou segurança.

### Backlog

O backlog vive na planilha "Backlog do agente de testes com IA" (artifact no claude.ai), com IDs `AGT-…`. Ao concluir uma história, cite o ID no commit e no código. Antes de marcar como pronta, confira o critério de aceite, e não só se o código existe.
