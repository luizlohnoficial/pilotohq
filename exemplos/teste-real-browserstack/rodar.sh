#!/usr/bin/env bash
# Teste real do agente no BrowserStack App Automate, com o app de exemplo Wikipedia.
# Uso (na pasta raiz do projeto):  BS_USER=... BS_KEY=... bash exemplos/teste-real-browserstack/rodar.sh
set -euo pipefail
: "${BS_USER:?defina BS_USER}"; : "${BS_KEY:?defina BS_KEY}"
export AGENTE_CHAVE="${AGENTE_CHAVE:-$(head -c 24 /dev/urandom | base64)}"
CFG=exemplos/teste-real-browserstack/agente.yaml

echo "1/6  Conferindo credenciais e plano do BrowserStack"
curl -sf -u "$BS_USER:$BS_KEY" https://api-cloud.browserstack.com/app-automate/plan.json || { echo "credenciais recusadas"; exit 1; }
echo

echo "2/6  Enviando o app de exemplo (Wikipedia) para o BrowserStack"
export BS_APP=$(curl -sf -u "$BS_USER:$BS_KEY" -X POST https://api-cloud.browserstack.com/app-automate/upload \
  -F "url=https://www.browserstack.com/app-automate/sample-apps/android/WikipediaSample.apk" -F "custom_id=agente-wikipedia" \
  | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).app_url))")
echo "     app: $BS_APP"

echo "3/6  Instalando e compilando o agente"
npm ci --silent && npm run build --silent

echo "4/6  Mapeando o app (até 30 toques) num Google Pixel 8 real"
node dist/cli.js mapear --alvo bs-android --config "$CFG" --build wikipedia-exemplo || true

echo "5/6  Explorando 5 minutos em busca de crash, tela em branco e erro"
node dist/cli.js explorar --alvo bs-android --config "$CFG" --minutos 5 --passos 40 || true

echo "6/6  Resultado"
node dist/cli.js mapa html --config "$CFG" --saida mapa-wikipedia.html
node dist/cli.js csv exportar --config "$CFG" --saida conhecimento-wikipedia.csv
node dist/cli.js custos --dias 1 --config "$CFG"
echo
echo "Mapa: mapa-wikipedia.html | Conhecimento: conhecimento-wikipedia.csv"
echo "Vídeos e logs das sessões: https://app-automate.browserstack.com/dashboard"
echo "Para ver no painel:  AGENTE_CHAVE=$AGENTE_CHAVE node dist/cli.js painel --config $CFG"
