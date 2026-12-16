# syntax=docker/dockerfile:1

FROM node:24.24.0-bookworm-slim AS deps
WORKDIR /app
# Build tools only in the dependency stage, in case a native module has no prebuilt binary.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:24.24.0-bookworm-slim AS build
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24.24.0-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/config \
    TZ=Europe/Berlin \
    UMASK=077 \
    BODY_SIZE_LIMIT=40M
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini gosu ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /config /app
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --from=build /app/server.mjs ./server.mjs
COPY --from=build /app/scripts/reset-auth.mjs ./scripts/reset-auth.mjs
COPY --from=build /app/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY --from=build /app/bin/rack-track-reset-auth /usr/local/bin/rack-track-reset-auth
RUN chmod 0755 /usr/local/bin/docker-entrypoint.sh /usr/local/bin/rack-track-reset-auth
EXPOSE 3000
VOLUME ["/config"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const h=process.env.HOST;const host=!h||h==='0.0.0.0'||h==='::'?'127.0.0.1':h;fetch('http://'+host+':'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "server.mjs"]
