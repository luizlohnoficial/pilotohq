# Imagem do PilotHQ (painel + fila + CLI). Para web local/BrowserStack; devices locais ficam fora do contêiner.
FROM mcr.microsoft.com/playwright:v1.65.2-noble AS base
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY dist ./dist
COPY painel ./painel
COPY sql ./sql
ENV NODE_ENV=production AGENTE_CONFIG=/config/agente.yaml
# segredos: AGENTE_CHAVE e senha do banco vêm do Key Vault pelo App Service/AKS, nunca da imagem
EXPOSE 8787
USER pwuser
CMD ["node", "dist/cli.js", "painel"]
