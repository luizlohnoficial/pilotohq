# Backlog × código

Estado de cada história do backlog depois desta entrega. Legenda:

- **Feito:** código pronto e coberto por teste.
- **Sem device:** código pronto, mas ainda não executado em celular real ou no BrowserStack.
- **Parcial:** parte da história ainda não está pronta (a nota diz qual).
- **Time:** depende de decisão ou acesso de vocês.

| Épico | Feito | Sem device | Parcial | Time |
|---|---|---|---|---|
| E0 Fundação | 004, 008, 009 | 002 | 007 (README e teste de mesa no lugar das ADRs) | 001 (já coberta pela visão geral), 003, 005, 006 |
| E1 Execução | 101, 105, 107, 108 | 102, 103, 104 | 106 (login provado no web demo) | |
| E2 Percepção e mapa | 201, 202, 203, 204, 205, 206, 207, 208, 209 | | | |
| E3 CSV | 301, 302, 303, 304, 305, 306, 307 | | | 308 |
| E4 Gateway | 401, 402, 403, 404, 406, 407 | 405 (sem GPU aqui) | | |
| E5 Português e scripts | 501, 502, 503, 504, 505, 507 | 506 (spec WebdriverIO; o Playwright foi executado) | | |
| E6 Exploração | 601, 602, 603, 604 | 605 (sem Azure DevOps real) | | |
| E7 iOS | | 701, 702, 703, 704 | | |
| E8 Web | 801, 802, 803, 804 | | | |
| E9 Painel | 901, 903 a 912 | | 902 (tokens e Easy Auth; falta a app registration), 913 (herdado do protótipo) | 914 |
| E10 Custos | 1001 a 1007 | | 1008 (views SQL prontas; faltam os dashboards) | |
| E11 Operação | 1103, 1104, 1105, 1106 | 1101 (pipeline e Dockerfile escritos, não executados) | 1102 (kv:// pronto; falta o cofre real) | 1107 |

| E12 Modo IA total | 1201 a 1205 | | | 1206 (comparar no app real) |
| E13 Configuração no painel | 1301, 1302, 1304, 1305 | 1303 (testado contra simulador da API) | | 1306 |
| E14 Velocidade e cache | 1401 a 1404 | | | 1405 |
| E15 Ideias do DragonCrawl | | | | 1501 a 1506 |
| E17 Mapeamento pelo código Flutter | 1701 a 1711 | | | Repositório real do app e permissão do build para comentar no PR |

## Notas

- **Modo IA total (novo):** é o mesmo agente no estilo do DragonCrawl, com a IA decidindo cada passo. Fica em `src/agent/ai-driver.ts` e é coberto por `test/e2e/ia-total.test.ts`. Pode ser escolhido por pedido ou como padrão no painel.

- **AGT-911 e AGT-1102:** as configurações (alvos, BrowserStack, IA, OTP, massa, segurança, custos, Azure Boards, Teams e usuários) ficam no painel e no banco. Os segredos são cifrados, há histórico de versões e cada mudança vai para a auditoria. O `agente.yaml` só aponta o banco e a chave.

- **AGT-206:** a tela é nomeada pelo título, por regra. A IA só nomeia telas sem título. No app demo, todas as 16 telas foram nomeadas sem IA.
- **AGT-205:** o crawler não toca nem em "Confirmar Pix" nem em "Bloquear cartão". Também não toca em "Abrir conta" e "Sair", que estão na lista de ações evitadas. O diálogo de biometria é tratado como transitório.
- **AGT-507:** fluxo liberado concluiu o Pix de R$ 0,01. Com R$ 5,00, o agente parou pelo teto do fluxo; sem fluxo, parou na confirmação.
- **AGT-1006:** os alertas de 80% e 100% são enviados uma vez por mês, pelo webhook do Teams.

Para medir a decisão sem IA, os testes ponta a ponta verificam três pontos:

- o mapeamento não faz nenhuma chamada de IA;
- os objetivos em caminho conhecido têm 100% dos passos decididos por grafo ou por regra;
- o planejador só recorre à IA quando a regra empata, e a regra de "tela mais funda" resolve a maioria dos empates.
