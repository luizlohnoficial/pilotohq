# Teste de mesa — AGT-008 e AGT-009

Feito antes de escrever código. Cada jornada foi percorrida no papel, passo a passo, pelo laço do agente:

1. ler a árvore (Semantics/UiAutomator2, XCUITest ou ARIA)
2. normalizar
3. tratar estado transitório (carregando, toast, diálogo do sistema)
4. reconhecer a tela (hash exato → Jaccard → pHash → embedding local → LLM)
5. decidir a ação (grafo → regra → modelo local → Haiku → Sonnet)
6. checar segurança (ação bloqueada, tela de confirmação, fluxo liberado)
7. agir
8. registrar transição, telemetria e custo

## Jornada 1 — Login com vínculo do aparelho

| # | Tela | O que o agente lê | Reconhece em | Ação | Segurança | Custo IA |
|---|---|---|---|---|---|---|
| 1 | Splash | só logo, sem acionáveis | regra de transitório | aguardar | — | 0 |
| 2 | Diálogo "Permitir notificações" | pacote `permissioncontroller` | regra de sistema | tocar "Não permitir" | — | 0 |
| 3 | Boas-vindas | "Entrar", "Abrir conta" | hash exato | tocar "Entrar" | "Abrir conta" fora do objetivo | 0 |
| 4 | CPF | campo editável "CPF" | hash exato | digitar CPF da massa | CPF mascarado em log | 0 |
| 5 | Senha | teclado virtual com dígitos em ordem aleatória | **falhou no papel**: a ordem muda a assinatura | digitar senha tocando pelo rótulo | senha nunca vai para log | 0 |
| 6 | OTP | campo de 6 dígitos | hash exato | buscar OTP no provedor | **falhou no papel**: código antigo podia ser lido | 0 |
| 7 | Biometria | diálogo do app | Jaccard | "Agora não" | — | 0 |
| 8 | Home | saldo, nome, data | **falhou no papel**: valores dinâmicos mudam o hash | — | saldo mascarado | 0 |

## Jornada 2 — Pix até a confirmação

| # | Tela | Reconhece em | Ação | Segurança | Custo IA |
|---|---|---|---|---|---|
| 1 | Home | hash (após normalizar) | "Pix" | — | 0 |
| 2 | Área Pix | hash | "Pagar com chave" | — | 0 |
| 3 | Chave | hash | digitar chave da massa | — | 0 |
| 4 | Valor | **ambígua**: mesma tela serve Pix e TED | digitar valor | valor mínimo só em fluxo liberado | 0 |
| 5 | Revisão | hash | — | — | 0 |
| 6 | Confirmação | hash | **parar** | botão pode se chamar "Confirmar", "Pagar" ou "Transferir agora" | 0 |

## Jornada 3 — Consulta de cartão

| # | Tela | Reconhece em | Ação | Observação | Custo IA |
|---|---|---|---|---|---|
| 1 | Cartões | **falhou no papel**: lista com N cartões muda o hash | tocar 1º cartão | — | 0 |
| 2 | Detalhe | hash | "Ver fatura" | — | 0 |
| 3 | Fatura | Jaccard | rolar | Flutter só monta o que está visível: elementos abaixo da dobra faltam | 0 |

Primeiro mapeamento das 3 jornadas (17 telas): cerca de 17 chamadas ao Haiku para nomear telas, ≈ US$ 0,004. Execuções seguintes em caminho conhecido: zero chamadas.

## Lacunas encontradas e como o código resolve

| # | Lacuna | Resolução no código |
|---|---|---|
| G1 | Teclado embaralhado muda a assinatura | `normalize.ts` ordena irmãos só-dígito e os colapsa em um elemento `keypad`; `typeOnKeypad()` toca por rótulo |
| G2 | Valores dinâmicos (saldo, data, nome, CPF) quebram o hash | normalizador troca números, moedas e datas por marcadores antes de assinar |
| G3 | Diálogos do sistema não são do app | `transient.ts` tem regras por pacote/bundle do sistema |
| G4 | OTP antigo podia ser lido | provedores pedem OTP com `desde` (instante do pedido) e descartam códigos anteriores |
| G5 | Rótulo do botão de confirmação varia | bloqueio por **tela marcada** como confirmação e por lista de verbos; na dúvida, bloqueia |
| G6 | Fluxo liberado precisa de identidade | executor carrega `flowId`; crawler e exploração nunca são liberados |
| G7 | Mesma tela para Pix e TED | título/cabeçalho entra na assinatura com peso maior |
| G8 | Listas de tamanho variável | itens repetidos com a mesma forma viram um modelo `list[*]` |
| G9 | Elementos abaixo da dobra | crawler rola e funde as árvores da mesma tela |

## AGT-009 — CSV e custos à mão

CSV de 30 linhas conferido contra as regras. Casos que viraram regra de validação:

- `(tela_id, plataforma, elemento_id)` repetido → erro
- `seletor_tipo` fora de `id, accessibility_id, semantics_label, text, xpath, css, test_id, role` → erro
- `destino_tela_id` que não existe no arquivo nem no mapa → aviso
- `sensivel=sim` com `dado_exemplo` parecido com CPF, conta ou telefone → erro (dado real em CSV)
- `bloqueado=sim` com `acao` preenchida → aviso
- arquivo com BOM ou separador `;` → aceito

Custo por teste, calculado na mão (teste de 12 passos, 2 min):

- IA: 0 chamadas no caminho conhecido; com 1 desvio resolvido pelo Haiku (≈ 2.000 tokens de entrada, 150 de saída) = US$ 0,000275
- Device no BrowserStack: US$ 199 por paralelo/mês ÷ (22 dias × 8 h × 60 min × 60% de uso) = US$ 0,0314/min → US$ 0,063 por teste

Conclusão: **o minuto de device custa cerca de 100× a IA**. Velocidade por passo é o que mais reduz custo. O custo de IA fica na mesma ordem do simulador da visão geral (≈ US$ 0,0006 por teste, que supõe alguns desvios a mais).
