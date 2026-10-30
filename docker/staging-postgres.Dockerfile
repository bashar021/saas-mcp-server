FROM postgres:17-bookworm

# pgAudit must be installed in the same PostgreSQL 17 image and preloaded at
# server start so role/privilege changes can be emitted to the DB log.
RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-17-pgaudit \
  && rm -rf /var/lib/apt/lists/*
