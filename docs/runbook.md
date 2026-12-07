# Runbook de operação (AGT-1106)

## Subir

1. Banco PostgreSQL 14+ criado e `sql/schema.sql` aplicado (as views servem ao Grafana).
2. `agente.yaml` com `banco` e `chaveCriptografia` (Key Vault) ou a variável `AGENTE_CHAVE`.
3. `node dist/cli.js painel` (ou a imagem Docker). Na primeira subida, o que estiver no YAML vira a versão 1 das configurações.
4. Em Configurações, faça nesta ordem:
   - em BrowserStack, informe usuário e chave e clique em "Testar conexão";
   - em Alvos, cadastre os destinos (bs-android, bs-ios, local-android…);
   - em Massa de teste, informe cpf, senha, telefone, chave_pix e valor_minimo da conta de homologação;
   - em SMS e código OTP, informe o provedor;
   - em IA, informe a chave, os tetos e o modo padrão;
   - em Usuários, cadastre quem acessa (o token aparece uma vez só).
5. Confira `GET /api/saude`: banco ok, chave de criptografia definida, BrowserStack configurado.

Sem usuários cadastrados, o painel só aceita acesso da própria máquina, aberto por `localhost` ou `127.0.0.1`. Pela rede, atrás de proxy ou por outro nome de host, recusa todo mundo. Em qualquer modo, pedidos vindos de páginas de outros sites são recusados, e o token na URL só vale para o stream de eventos.

## Rotina

| Quando | O quê |
|---|---|
| A cada build de homologação | Envie o APK/IPA em Configurações (ou pelo pipeline) e peça "Mapear" (incremental) |
| Toda noite (pipeline) | Mapeamento incremental, regressão no modo econômico, exploração de 20 min |
| Toda manhã | Painel › Falhas: abrir bug ou descartar com motivo |
| Toda semana | Painel › Custos: conferir o custo por jornada; telas novas que pedem IA vão para o CSV |
| A cada 6 h (automático) | Retenção: prompts auditados com mais de 90 dias, evidências com mais de 30 dias e cache de IA são apagados, e o job fica registrado na auditoria |

## Pausar e trocar

- **Pausar a IA:** em Configurações › IA, marque "Desligar IA". O agente segue só com mapa e regras, e pedidos no modo IA total são recusados.
- **Trocar de provedor de IA** (API da Anthropic ↔ Microsoft Foundry): troque o endereço, a chave e a autenticação em Configurações › IA e clique em "Testar".
- **Trocar a chave do BrowserStack:** em Configurações › BrowserStack, informe a nova chave e salve. Os drivers dos alvos afetados são recriados na próxima execução.
- **Girar a chave de criptografia:** com a chave antiga, rode `agente config mostrar` para conferir. Depois, com a nova chave, reinforme os segredos no painel. Os segredos antigos ficam ilegíveis sem a chave antiga.

## Reagir a problemas

| Sintoma | O que fazer |
|---|---|
| "Teto de gasto de IA atingido" | O circuito fica aberto até o dia seguinte. Aumente o teto em Configurações › IA, se fizer sentido, ou siga no modo econômico |
| "Ambiente de produção detectado" | Pare tudo e confira o alvo e o app enviado. O agente se recusa a rodar em produção, e é assim que deve ser |
| Muitos "parou em segurança" | O objetivo pede para concluir uma transação. Use um fluxo liberado (até R$ 10) ou ajuste o objetivo para "até a confirmação" |
| Testes falhando depois de um build | Peça "Mapear" e confira Conhecimento › divergentes. Se a tela mudou muito, rode uma vez no modo IA total: ele reaprende o caminho |
| OTP não chega | Confira o provedor em Configurações › SMS e código OTP. Só valem códigos enviados depois do último toque |
| BrowserStack recusa a sessão | Clique em "Testar conexão" e veja os paralelos em uso. A fila espera o paralelo liberar |
| Painel sem dados | Confira `GET /api/saude` e os logs do contêiner |

## Jornadas com espera (processos assíncronos)

Use quando o resultado não aparece na hora: Pix agendado, lote noturno, compensação no próximo dia útil, retorno de parceiro.

- **Cadastro:** em Jornadas › Editar › "Espera por processo assíncrono", escolha o tipo e clique em "Inserir espera". A linha entra entre os objetivos, na posição do cursor. Por CSV, escreva a espera como mais um objetivo na coluna `objetivos`, separado por `|`.
  - `Aguardar 30 minutos`: espera um tempo fixo, de segundos até 7 dias.
  - `Aguardar até 22:00`: espera até o próximo 22:00, no fuso de Brasília.
  - `Aguardar até 06:00 do próximo dia útil`: pula fins de semana e os feriados de `limites.feriados` (formato AAAA-MM-DD).
  - `Aguardar processamento: <verificação> (a cada 15 min, até 6 h)`: repete a verificação até ela passar. Se o prazo acabar, a jornada falha com "Processamento não concluiu no prazo".
- **Execução:** uma jornada com espera vira um pedido só, com as etapas em ordem. Na espera, o pedido fica "Em espera" sem prender device nem gastar IA. O agendador confere a fila a cada 30 s e devolve o pedido na hora certa. O estado fica no banco, então a jornada continua mesmo se o agente reiniciar. A jornada também vira um pedido só quando "Rodar em ordem" está marcado.
- **Painel (Visão geral › fila):**
  - "Retomar agora" pula o resto da espera. Numa espera por processamento, a verificação roda na hora.
  - "Colocar em espera" ou "Adiar" aceita vazio (fica parada até alguém retomar), minutos ou um horário. Se a jornada está rodando, ela pausa ao fim da etapa atual.
  - "Cancelar" encerra a jornada.
- **API:** `POST /api/requests/{id}/espera` com `{minutos}`, `{ate}` ou `{}`, e `POST /api/requests/{id}/retomar`. As duas pedem o perfil qa e ficam na auditoria.

## BrowserStack

Veja `docs/browserstack-conformidade.md`, que compara a integração com a documentação oficial.
O acesso dos devices à homologação já está resolvido: o túnel está configurado no BrowserStack e a faixa de IPs dele está liberada pela segurança.

## Painel: atalhos e recursos de uso rápido

- **Busca e comandos:** `Ctrl+K`, `/` ou o campo "Buscar…" do menu procuram execuções, falhas, telas do mapa, jornadas e ações ("Ver falhas novas", "Cadastrar jornada", "Baixar custos em CSV").
- **Navegação:** `g` e depois a letra: `v` visão geral, `m` mapa, `j` jornadas, `e` execuções, `f` falhas, `c` custos. `n` abre uma nova solicitação e `?` mostra todos os atalhos.
- **Tabelas:** clique no cabeçalho para ordenar e clique de novo para inverter. Os filtros mostram "N de M" e têm "Limpar filtros". Nas linhas, `Enter` abre o detalhe. No celular, cada linha vira um cartão.
- **Indicadores da visão geral:** clique para abrir a lista já filtrada. Por exemplo, "Taxa de sucesso" abre as execuções que falharam.
- **Solicitar:** os objetivos das jornadas e os testes que já passaram aparecem como sugestões. `Ctrl+Enter` envia o pedido.
- **Mapa:** arraste para mover, `Ctrl` + roda do mouse para zoom. Os botões `+`, `−` e "Ajustar" (ou as teclas `+`, `−` e `0`) também funcionam.

## Código do app Flutter (E17)

O PilotHQ lê o código do app (Android e iOS) e aprende com ele. A leitura é estática: não compila o app, não precisa do Flutter SDK e **nenhuma linha de código vai para IA**. O código não sai da rede: o clone fica na pasta de trabalho do agente.

- **Configurar:** Configurações › Código do app. Escolha "Repositório Git" (URL HTTPS sem usuário nem token, branch, token de leitura e a pasta do app, se for monorepo) ou "Pasta local". O token fica cifrado e só vai no cabeçalho do git, nunca na URL nem no `.git/config`.
- **Ler:** "Ler o código agora" (Configurações ou Conhecimento), `POST /api/codigo/analisar` (perfil qa, fica na auditoria) ou `agente codigo analisar [--caminho <pasta>]`. Roda numa fila própria e não ocupa device.
- **O que ele tira do código:** telas (classes de página do GoRouter, auto_route, `MaterialApp.routes` e `onGenerateRoute`, inclusive rotas em constantes e aninhadas), navegação com o botão que dispara cada ida, textos do `.arb` em português, Keys e `Semantics(identifier)`, regras dos campos (máscara, tamanho, teclado e mensagens dos validadores), telas presas a uma plataforma (`Platform.isIOS`, widgets Cupertino) e flavors.
- **O que muda no agente:**
  - Telas do código são casadas com o mapa por título, rótulos e Keys. Cada tela casada ganha a etiqueta `codigo`, a classe e o arquivo de origem, e os campos ganham regras e um valor de exemplo válido.
  - Telas que estão no código e o agente ainda não alcançou aparecem com o caminho sugerido, e o crawler passa a tocar esses botões primeiro no próximo mapeamento.
  - Os validadores viram testes sugeridos ("preencher CPF com 123.456 e ver CPF inválido"), com o botão "Pedir este teste".
  - No mapa, essas telas aparecem tracejadas como "Só no código".
- **Segredos:** se o código tiver chave de API, token ou chave privada, o PilotHQ mostra o tipo, o arquivo e a linha com só o final do valor, e ignora o valor. Avise o time do app para tirar do repositório e trocar a chave.
- **Identificadores:** Conhecimento › Código do app mostra quantos botões e campos têm Key ou Semantics estável e baixa a lista do que falta (CSV). `agente codigo lint --minimo 80` falha abaixo do mínimo.
- **No PR do app:** `exemplos/pipeline-pr-app-flutter.yml` roda `agente codigo diff` entre a branch de destino e o PR e comenta no PR as telas novas, alteradas e removidas e os testes sugeridos. Usa o token do próprio build (`System.AccessToken`); a conta do build precisa de "Contribute to pull requests" no repositório.
