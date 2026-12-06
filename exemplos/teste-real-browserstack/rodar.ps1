# Teste real do agente no BrowserStack (Windows PowerShell). Na pasta raiz do projeto:
#   $env:BS_USER="..."; $env:BS_KEY="..."; .\exemplos\teste-real-browserstack\rodar.ps1
$ErrorActionPreference = "Stop"
if (-not $env:BS_USER -or -not $env:BS_KEY) { throw "Defina BS_USER e BS_KEY" }
if (-not $env:AGENTE_CHAVE) { $env:AGENTE_CHAVE = [Convert]::ToBase64String((1..24 | ForEach-Object { Get-Random -Max 256 })) }
$cfg = "exemplos/teste-real-browserstack/agente.yaml"
$auth = "Basic " + [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("$($env:BS_USER):$($env:BS_KEY)"))

Write-Host "1/6  Conferindo credenciais e plano do BrowserStack"
Invoke-RestMethod -Headers @{Authorization=$auth} https://api-cloud.browserstack.com/app-automate/plan.json | Format-List

Write-Host "2/6  Enviando o app de exemplo (Wikipedia)"
$form = @{ url = "https://www.browserstack.com/app-automate/sample-apps/android/WikipediaSample.apk"; custom_id = "agente-wikipedia" }
$env:BS_APP = (Invoke-RestMethod -Method Post -Headers @{Authorization=$auth} -Form $form https://api-cloud.browserstack.com/app-automate/upload).app_url
Write-Host "     app: $env:BS_APP"

Write-Host "3/6  Instalando e compilando o agente"
npm ci; npm run build

Write-Host "4/6  Mapeando o app num Google Pixel 8 real"
node dist/cli.js mapear --alvo bs-android --config $cfg --build wikipedia-exemplo

Write-Host "5/6  Explorando 5 minutos"
node dist/cli.js explorar --alvo bs-android --config $cfg --minutos 5 --passos 40

Write-Host "6/6  Resultado"
node dist/cli.js mapa html --config $cfg --saida mapa-wikipedia.html
node dist/cli.js csv exportar --config $cfg --saida conhecimento-wikipedia.csv
node dist/cli.js custos --dias 1 --config $cfg
Write-Host "Vídeos e logs: https://app-automate.browserstack.com/dashboard"
