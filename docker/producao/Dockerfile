# Imagem de produção do Gestão de Obras: API (Fastify) que também entrega a interface já
# compilada. Um único serviço fica atrás do proxy HTTPS.
#
#   docker build -f docker/producao/Dockerfile -t gestao-obras:VERSAO .
#   docker buildx build --platform linux/arm64 -f docker/producao/Dockerfile -t gestao-obras:VERSAO-arm64 --load .
#
# Nenhum segredo entra na imagem: senhas, chave de sessão e SMTP chegam por variáveis de
# ambiente na execução. O .dockerignore deixa de fora .env, .git, backups e capturas.

ARG NODE_VERSION=24.18.0

# ---------------------------------------------------------------------------
# 1. Compilação: dependências completas e build da API e da interface.
#    A API sai num pacote único, com as dependências embutidas.
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-alpine AS compilacao
WORKDIR /src
ENV CI=true

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/api apps/api
COPY apps/web apps/web
RUN cd apps/api && npx tsup --config tsup.producao.config.ts \
 && cd /src && npm run build -w @gestao-obras/web

# ---------------------------------------------------------------------------
# 2. Execução: só o pacote da API, as migrações e a interface. Sem node_modules.
#    Roda com o usuário sem privilégios da imagem oficial (node).
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-alpine AS execucao
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=3000 \
    WEB_DIST=/app/web
WORKDIR /app

# O gerenciador de pacotes não é necessário em execução.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

COPY --from=compilacao --chown=root:root /src/apps/api/dist ./apps/api/dist
# As migrações ficam ao lado de dist: dist/db/migrate.js as procura em ../../drizzle.
COPY --from=compilacao --chown=root:root /src/apps/api/drizzle ./apps/api/drizzle
COPY --from=compilacao --chown=root:root /src/apps/web/dist ./web

# Arquivos de propriedade do root e só leitura para o processo; o processo roda como "node".
USER node
EXPOSE 3000

# Saúde: a API responde e consegue falar com o banco.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.API_PORT||3000)+'/api/saude').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "apps/api/dist/server.js"]
