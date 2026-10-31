FROM postgres:17-bookworm

# postgresql-17-standardization-plan.md section 8: bookworm is the decided
# image variant (full apt extension catalogue — pg_stat_statements, pg_trgm,
# btree_gin, pgcrypto, pgaudit — vs. alpine's narrower set). Debian's own
# nodejs package on bookworm is too old for this project's Node >=22
# requirement, so Node 22 comes from NodeSource instead. tini and gosu (the
# Debian equivalent of alpine's su-exec, same "drop privileges and exec"
# semantics) are both ordinary apt packages on bookworm.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
  && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
  && apt-get install -y --no-install-recommends nodejs tini gosu postgresql-17-pgaudit \
  && npm install --global npm@11.7.0 \
  && apt-get purge -y --auto-remove curl gnupg \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/mcp-backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/ ./
RUN npm run prisma:generate && npm run build && npm prune --omit=dev

COPY docker/container-entrypoint.sh /usr/local/bin/mcp-container-entrypoint
COPY docker/backup.sh /usr/local/bin/mcp-backup
COPY docker/verify-backup-restore.sh /usr/local/bin/mcp-verify-backup-restore
RUN chmod 0755 /usr/local/bin/mcp-container-entrypoint /usr/local/bin/mcp-backup /usr/local/bin/mcp-verify-backup-restore

ENV NODE_ENV=production \
    PORT=4100 \
    PGDATA=/var/lib/postgresql/data
EXPOSE 4100 5432
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/mcp-container-entrypoint"]
