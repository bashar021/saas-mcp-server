# Provider-neutral runtime image for staging/production. The existing root
# Dockerfile remains the local all-in-one PostgreSQL + API development stack.
FROM node:22-bookworm-slim AS base
ENV NODE_ENV=production PORT=10000
WORKDIR /opt/mcp-backend
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl tini \
  && npm install --global npm@11.7.0 \
  && rm -rf /var/lib/apt/lists/*

FROM base AS build
ENV NODE_ENV=development
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/ ./
RUN npm run prisma:generate && npm run build && npm prune --omit=dev

FROM base AS runtime
COPY --from=build --chown=node:node /opt/mcp-backend/package.json ./package.json
COPY --from=build --chown=node:node /opt/mcp-backend/node_modules ./node_modules
COPY --from=build --chown=node:node /opt/mcp-backend/dist ./dist
COPY --from=build --chown=node:node /opt/mcp-backend/prisma ./prisma
COPY --chown=root:root docker/backend-entrypoint.sh /usr/local/bin/mcp-backend-entrypoint
RUN chmod 0555 /usr/local/bin/mcp-backend-entrypoint
USER node
EXPOSE 10000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 \
  CMD node -e "const p=process.env.PORT||4100; fetch('http://127.0.0.1:'+p+'/health/ready',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["tini", "--", "/usr/local/bin/mcp-backend-entrypoint"]
CMD ["serve"]
