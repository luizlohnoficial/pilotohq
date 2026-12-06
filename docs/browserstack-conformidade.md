# BrowserStack: conferência com a documentação oficial

Revisão feita em 06/12/2026 contra a documentação pública do BrowserStack (App Automate e Automate).
Cada linha diz o que a doc pede, como o agente faz e onde está no código.

| Tema | O que a documentação pede | Como o agente faz | Código |
|---|---|---|---|
| Protocolo W3C | Capacidades do BrowserStack dentro de `bstack:options`; o que fica fora não é honrado. Capacidades do Appium com prefixo `appium:` | Tudo do BrowserStack em `bstack:options`; `appium:deviceName/platformVersion` removidos quando roda no BrowserStack | `drivers/appium.ts` `buildCapabilities` |
| Hub | `hub-cloud.browserstack.com/wd/hub` (HTTPS) | Igual | `drivers/appium.ts` `connect` |
| Versão do Appium | `appiumVersion` com versão exata da lista suportada (ex.: 2.19.0, 3.9.0) | **Corrigido**: antes enviava `2.x`. Agora padrão 2.19.0, escolhida no painel e validada (`x.y.z`) | `BS_APPIUM_VERSION_PADRAO`, painel › Integrações |
| Dados sensíveis | `maskCommands` com `setValues, getValues, setCookies, getCookies`; mascara só logs de texto e brutos. Log do Appium não é mascarável, desligar com `appiumLogs: false` | **Novo**: `maskCommands` sempre ligado; `appiumLogs`, `deviceLogs`, `networkLogs` desligados por padrão; vídeo configurável | `BS_MASK_COMMANDS`, painel › Evidências |
| Resultado do teste | O BrowserStack não sabe se o teste passou: marcar com `browserstack_executor` `setSessionStatus` (motivo até 256 caracteres) ou `PUT /app-automate/sessions/{id}.json` / `PUT /automate/sessions/{id}.json` | **Novo**: ao fim de cada execução o agente marca passed/failed com motivo mascarado; função REST para marcar depois | `RunRecorder.finish`, `reportStatus`, `markSession` |
| Rede interna (homologação) | Acesso pela rede: túnel BrowserStack Local ou liberação dos IPs do BrowserStack | Na Ailos o acesso já está resolvido: o túnel está configurado no BrowserStack e a faixa de IPs dele está na lista de liberação da segurança. O agente não gerencia túnel | — |
| Playwright no Automate | `wss://cdp.browserstack.com/playwright?caps=…`, `browser`, `os`, `os_version`, `client.playwrightVersion` | **Ajustado**: envia `client.playwrightVersion` (versão instalada), `project/build/name`, máscara e marcação via `page.evaluate` | `drivers/playwright.ts` |
| Envio do app | `POST /app-automate/upload` com `file` ou `url`; resposta `app_url` (`bs://`) | Igual, pelo painel ou pipeline; `custom_id` opcional | `integrations/browserstack.ts` `uploadApp` |
| Retenção | Apps apagados 30 dias após o último uso | **Novo**: lista de apps alerta envios com mais de 25 dias | `appExpirando` |
| Plano e paralelos | `GET /app-automate/plan.json` e `/automate/plan.json` | "Testar conexão" mostra plano, paralelos em uso e fila | `testBrowserStack` |
| Devices | `GET /app-automate/devices.json` | Lista no cadastro de alvos | `listDevices` |
| Credenciais | Usuário e chave fora do código | Cifradas no banco (AES-256-GCM), mascaradas no painel e nos erros | `core/settings.ts`, `ai/mask.ts` |

## Pendências que dependem do ambiente real

- Validar no BrowserStack, com o APK de homologação, se o vídeo pode ficar ligado. Ele mostra a tela inteira, então a decisão é do DPO.
- Rodar o kit `exemplos/teste-real-browserstack` numa máquina com acesso ao BrowserStack. O ambiente de desenvolvimento deste projeto bloqueia o domínio.

## Fontes

- https://www.browserstack.com/app-automate/capabilities?tag=w3c
- https://www.browserstack.com/docs/app-automate/appium/set-up-tests/set-appium-version
- https://www.browserstack.com/docs/app-automate/appium/hide-sensitive-data
- https://www.browserstack.com/docs/app-automate/appium/set-up-tests/debugging-options
- https://www.browserstack.com/docs/app-automate/appium/set-name-and-status-of-test
- https://www.browserstack.com/docs/app-automate/api-reference/appium/sessions
- https://www.browserstack.com/docs/app-automate/api-reference/appium/apps
- https://www.browserstack.com/docs/app-automate/api-reference/appium/plan
- https://www.browserstack.com/docs/app-automate/appium/upload-app-from-filesystem
- https://www.browserstack.com/docs/automate/playwright/migrate-existing-test-suites
- https://www.browserstack.com/docs/automate/playwright/mark-test-status
