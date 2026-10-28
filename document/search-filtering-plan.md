# Search & Filtering — The Query Interface Layer

## Execution amendment — 2026-10-26

- **Plan ID / stage:** SEARCH / G; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** TENANT, RBAC, GW. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own shared filtering/sort/pagination implementation for tenant lists.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** GW owns response format; RBAC/tenant filtering happens before pagination and facets. Redis result caching is optional and includes authorization scope.
- **Acceptance gate:** Stable cursor ordering avoids omissions/duplicates on ties; invalid sort/filter fields fail; facets, exports and search never leak other tenants.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: The shared query infrastructure that EVERY list endpoint uses for filtering, sorting, searching, and paginating data. Covers: `SearchModule` (shared service layer), `PaginationQueryDto` (offset + cursor), `FilterBuilder` (type-safe Prisma `where` construction from query params), `SortBuilder` (validated sort fields per entity, SQL-injection-safe), full-text search via PostgreSQL `tsvector`/`tsquery` (audit logs, MCP tools, users), trigram fuzzy search via `pg_trgm` (names, descriptions), `SearchableEntity` registry (15 entities with declared filter/sort/search fields), cursor-based pagination for large datasets (audit logs, login events, webhook deliveries), faceted counts for filter UIs, typeahead/autocomplete service, query cost guard (prevent unbounded queries), search response standardization (`PaginatedResponse<T>`, highlight snippets), and search-specific rate limiting. This module provides the reusable query patterns that 15+ list endpoints depend on but each currently reinvents.  
> **NOT to be confused with**: Individual endpoint logic (what data each endpoint returns). Those modules define WHAT to list. This module defines HOW — the shared DTOs, builders, indexes, and patterns beneath all list endpoints.  
> **Depends on**: TENANT, RBAC, GW; authoritative gates are listed above and in [modules.md](modules.md).
> **Consumed by**: ALL modules with list endpoints — Audit Log, Platform Admin, Webhook Outbound, Billing (3), IP Security, Compliance, Config/Quotas, Settings, MCP Tools, Multi-Tenancy  
> **Tech stack**: PostgreSQL 17 (tsvector, pg_trgm, GIN indexes) · Prisma 6 · class-validator · class-transformer · Redis (optional result caching)

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — Query Pipeline](#2-architecture-overview--query-pipeline)
3. [Design Decisions — PostgreSQL-Native Search](#3-design-decisions--postgresql-native-search)
4. [SearchModule — The Global Query Layer](#4-searchmodule--the-global-query-layer)
5. [PaginationQueryDto — Offset + Cursor](#5-paginationquerydto--offset--cursor)
6. [PaginatedResponse — Standardized List Output](#6-paginatedresponse--standardized-list-output)
7. [FilterBuilder — Type-Safe Where Construction](#7-filterbuilder--type-safe-where-construction)
8. [SortBuilder — Validated Sort Fields](#8-sortbuilder--validated-sort-fields)
9. [Searchable Entity Registry — All 15 Entities](#9-searchable-entity-registry--all-15-entities)
10. [Full-Text Search — tsvector + tsquery](#10-full-text-search--tsvector--tsquery)
11. [Trigram Fuzzy Search — pg_trgm](#11-trigram-fuzzy-search--pg_trgm)
12. [Cursor-Based Pagination](#12-cursor-based-pagination)
13. [Faceted Counts for Filter UIs](#13-faceted-counts-for-filter-uis)
14. [Typeahead / Autocomplete Service](#14-typeahead--autocomplete-service)
15. [Query Cost Guard — Preventing Unbounded Queries](#15-query-cost-guard--preventing-unbounded-queries)
16. [Search Result Caching](#16-search-result-caching)
17. [Search-Specific Rate Limiting](#17-search-specific-rate-limiting)
18. [Search Indexes — Complete Registry](#18-search-indexes--complete-registry)
19. [Per-Entity Filter, Sort & Search Specification](#19-per-entity-filter-sort--search-specification)
20. [Frontend Integration — Ant Design Table + Search](#20-frontend-integration--ant-design-table--search)
21. [How This Module Connects to All Others](#21-how-this-module-connects-to-all-others)
22. [NestJS Module Architecture](#22-nestjs-module-architecture)
23. [Prometheus Metrics — Search Observability](#23-prometheus-metrics--search-observability)
24. [Security Considerations](#24-security-considerations)
25. [Performance Optimization Patterns](#25-performance-optimization-patterns)
26. [Migration — Adding tsvector Columns & Indexes](#26-migration--adding-tsvector-columns--indexes)
27. [Testing Strategy](#27-testing-strategy)
28. [When to Add Elasticsearch](#28-when-to-add-elasticsearch)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW — 15 ENTITIES HAVE LIST ENDPOINTS, AND EVERY ONE REINVENTS SEARCH:

AUDIT LOG PLAN says:         "buildWhere() in AuditQueryService"        — audit-specific, not reusable
PLATFORM ADMIN says:         "@Query('search') with ILIKE"              — no shared search DTO
API GATEWAY PLAN says:       "PaginatedResponse<T> with limit/offset"   — interface defined, not implemented
WEBHOOK OUTBOUND says:       "@Query('status') filter"                  — ad-hoc query param
DATABASE OPERATIONS says:    "cursor-based pagination preferred"        — mentioned, never built
IP SECURITY says:            "pageSize=20"                              — different pagination defaults per endpoint
BILLING says:                "limit/offset, default 25"                 — yet another pagination config

RESULT:
├─ 15 entities with list endpoints, each with DIFFERENT:
│  ├─ Query parameter names (limit vs pageSize, offset vs page vs skip)
│  ├─ Pagination patterns (some offset, none cursor, inconsistent defaults)
│  ├─ Filter validation (some validate, most don't)
│  ├─ Sort validation (NONE — sort fields pass raw to SQL → injection risk)
│  ├─ Response shapes (some { data, total }, some just array)
│  └─ Search patterns (some ILIKE, some none)
├─ No shared PaginationQueryDto — each controller declares its own @Query params
├─ No shared FilterBuilder — each service builds Prisma WHERE manually
├─ No sort whitelist validation — sort field goes directly into orderBy
├─ No full-text search — only ILIKE with pg_trgm (slow for long text)
├─ No cursor pagination — all large tables use offset (slow at high offsets)
├─ No faceted counts — filter UIs don't show counts per category
├─ No typeahead — platform admin search requires 3 chars, no debounce
├─ No query cost guard — unbounded date range + no filters = full table scan
├─ No search caching — same search repeated 10 times = 10 identical queries
├─ No search metrics — can't tell which searches are slow
└─ No search rate limit — expensive ILIKE counts same as simple GET by ID

THIS MODULE STANDARDIZES:

    ┌─────────────────────────────────────────────┐
    │  HTTP Request: GET /api/v1/audit-logs       │
    │  ?search=login&category=AUTH&sort=-createdAt │
    │  &after=cursor123&limit=25                   │
    └──────────────────┬──────────────────────────┘
                       │
    ┌──────────────────▼──────────────────────────┐
    │  SEARCH MODULE PIPELINE                      │
    │                                              │
    │  1. PaginationQueryDto  (validate limit,     │
    │     offset/cursor, enforce max)              │
    │  2. FilterBuilder       (type-safe WHERE     │
    │     from declared filter fields)             │
    │  3. SortBuilder         (validate sort field │
    │     against whitelist, prevent injection)    │
    │  4. SearchService       (tsvector OR trgm    │
    │     depending on entity config)              │
    │  5. QueryCostGuard      (reject unbounded    │
    │     queries, enforce date range)             │
    │  6. Search Cache        (Redis cache for     │
    │     repeated searches, short TTL)            │
    │  7. PaginatedResponse   (standardized shape  │
    │     with data, total, cursor, hasMore)       │
    └──────────────────┬──────────────────────────┘
                       │
    ┌──────────────────▼──────────────────────────┐
    │  Prisma query with:                          │
    │  - WHERE from FilterBuilder                  │
    │  - ORDER BY from SortBuilder                 │
    │  - LIMIT/OFFSET or cursor from Pagination    │
    │  - RLS-scoped (tenant isolation)             │
    └──────────────────────────────────────────────┘
```

---

## 2. Architecture Overview — Query Pipeline

```
┌──────────────────────────────────────────────────────────────────────┐
│  SEARCH & FILTERING — 4 LAYERS                                      │
│                                                                      │
│  LAYER 1: QUERY PARAMETER VALIDATION (Controller)                   │
│  ├─ PaginationQueryDto: limit (1-100, default 25), offset/cursor   │
│  ├─ Entity-specific FilterDto: validated filter fields              │
│  ├─ SortQueryDto: sort field + direction (whitelist-validated)      │
│  ├─ SearchQueryDto: search string (min 1 char, max 200 chars)      │
│  └─ class-validator + class-transformer (auto-transform types)      │
│                                                                      │
│  LAYER 2: QUERY BUILDING (Service)                                  │
│  ├─ FilterBuilder: DTO → Prisma WHERE object                       │
│  ├─ SortBuilder: sort param → Prisma orderBy (validated)           │
│  ├─ SearchBuilder: search string → tsvector/ILIKE/trgm query       │
│  ├─ QueryCostGuard: reject expensive queries (no filters + large)  │
│  └─ Combines: WHERE (filter + search + RLS) + ORDER BY + pagination│
│                                                                      │
│  LAYER 3: QUERY EXECUTION (Prisma / Raw SQL)                       │
│  ├─ Prisma findMany: most entities (structured queries)            │
│  ├─ Prisma $queryRaw: full-text search with ts_rank (ranking)      │
│  ├─ COUNT query: parallel count for total (offset pagination)      │
│  ├─ Faceted counts: GROUP BY category + count (filter UI)          │
│  └─ RLS: all queries scoped by organization_id automatically       │
│                                                                      │
│  LAYER 4: RESPONSE FORMATTING                                       │
│  ├─ PaginatedResponse<T>: { data, total, limit, offset, hasMore } │
│  ├─ CursorPaginatedResponse<T>: { data, nextCursor, hasMore }     │
│  ├─ FacetedResponse<T>: { data, facets: { field: counts } }       │
│  └─ Search highlight: ts_headline for full-text matches            │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — PostgreSQL-Native Search

```
DECISION 1: POSTGRESQL-NATIVE (not Elasticsearch, not Meilisearch)

WHY POSTGRESQL:
├─ Already deployed: no additional infrastructure
├─ Consistency: search results reflect latest data (no sync lag)
├─ RLS: search queries automatically tenant-scoped
├─ Transactions: search + write in same transaction
├─ Sufficient: our scale (<100K rows per table) doesn't need ES
├─ Cost: $0 additional (vs $200+/mo for managed ES)
├─ Complexity: no index sync pipeline, no eventual consistency
└─ PostgreSQL 16 search features are mature and fast

POSTGRESQL SEARCH CAPABILITIES:
├─ tsvector/tsquery: built-in full-text search with ranking
│  └─ Supports: stemming, stop words, phrase search, boolean operators
├─ pg_trgm: trigram-based fuzzy matching (ILIKE acceleration)
│  └─ Supports: case-insensitive substring match, similarity scoring
├─ GIN indexes: inverted indexes for tsvector and trigram
│  └─ Performance: sub-millisecond search on indexed columns
├─ ts_rank: relevance scoring for full-text results
├─ ts_headline: snippet generation with highlighted matches
└─ unaccent: accent-insensitive search (café → cafe)

WHEN WE NEED POSTGRESQL SEARCH:
├─ Audit log search: full-text on description + metadata (tsvector)
├─ MCP tool search: full-text on name + description (tsvector)
├─ User search: fuzzy match on name + email (pg_trgm)
├─ Org search: fuzzy match on name + slug (pg_trgm)
├─ All other entities: simple equality filters (Prisma WHERE)

DECISION 2: TWO SEARCH STRATEGIES

STRATEGY A — FULL-TEXT SEARCH (tsvector + tsquery):
├─ For: audit logs, MCP tools (longer text, need ranking)
├─ How: tsvector column + GIN index + ts_rank for ordering
├─ Query: WHERE search_vector @@ to_tsquery('english', 'login & failed')
├─ Supports: boolean operators (AND, OR, NOT), phrase, prefix
└─ Index: GIN on tsvector column (~fast, ~small overhead)

STRATEGY B — TRIGRAM FUZZY SEARCH (pg_trgm + ILIKE):
├─ For: user names, org names, email addresses (short text, typo-tolerant)
├─ How: GIN index with gin_trgm_ops + ILIKE query
├─ Query: WHERE name ILIKE '%search_term%' (index-accelerated with pg_trgm)
├─ Supports: case-insensitive substring match, prefix, suffix
└─ Index: GIN with gin_trgm_ops (~fast, tolerates typos)

DECISION 3: OFFSET + CURSOR PAGINATION (both, per entity)

OFFSET-BASED (most entities):
├─ Simple: skip/take (Prisma native)
├─ UI: page numbers (Ant Design Table pagination)
├─ Cost: OFFSET N = skip N rows (slow at high offset, fine for <10K)
├─ Used for: billing, webhook endpoints, IP lists, settings, quotas

CURSOR-BASED (large/time-series entities):
├─ Efficient: keyset pagination (no row skipping)
├─ UI: "Load more" or infinite scroll
├─ Cost: constant time regardless of depth
├─ Used for: audit logs, login events, webhook deliveries, usage records
└─ Cursor: Base64-encoded { id, createdAt } of last item

WHEN TO USE WHICH:
├─ < 10K total rows AND user needs page numbers → offset
├─ > 10K total rows OR time-series → cursor
├─ Export/scroll → cursor (always)
└─ Table with "jump to page 50" → offset (cursor can't jump)
```

---

## 4. SearchModule — The Global Query Layer

```typescript
// src/search/search.module.ts

import { Global, Module } from '@nestjs/common';
import { FilterBuilderService } from './filter-builder.service';
import { SortBuilderService } from './sort-builder.service';
import { SearchService } from './search.service';
import { QueryCostGuardService } from './query-cost-guard.service';
import { FacetService } from './facet.service';
import { TypeaheadService } from './typeahead.service';

@Global()
@Module({
  providers: [
    FilterBuilderService,
    SortBuilderService,
    SearchService,
    QueryCostGuardService,
    FacetService,
    TypeaheadService,
  ],
  exports: [
    FilterBuilderService,
    SortBuilderService,
    SearchService,
    QueryCostGuardService,
    FacetService,
    TypeaheadService,
  ],
})
export class SearchModule {}
```

---

## 5. PaginationQueryDto — Offset + Cursor

```typescript
// src/search/dto/pagination-query.dto.ts

import { IsOptional, IsInt, Min, Max, IsString, MaxLength } from 'class-validator';
import { Type } from 'class-transformer';

export class OffsetPaginationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 25;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;
}

export class CursorPaginationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 25;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  after?: string; // Base64-encoded cursor from previous response

  @IsOptional()
  @IsString()
  @MaxLength(512)
  before?: string; // For backward pagination
}

export class SearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string; // Free-text search across configured fields
}

export class SortQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  sort?: string; // Format: "field" (asc) or "-field" (desc)
}
```

```
QUERY PARAMETER CONVENTIONS:

GET /api/v1/audit-logs?limit=25&offset=0&sort=-createdAt&search=login&category=AUTH

Parameter     │ Type     │ Default │ Notes
──────────────┼──────────┼─────────┼────────────────────────────
limit         │ number   │ 25      │ 1-100, clamped by class-validator
offset        │ number   │ 0       │ For offset-based pagination
after         │ string   │ —       │ Cursor for cursor-based pagination
before        │ string   │ —       │ Backward cursor (optional)
sort          │ string   │ varies  │ "-createdAt" = DESC, "name" = ASC
search        │ string   │ —       │ Free-text search, max 200 chars
[filterField] │ varies   │ —       │ Entity-specific filters (category, status, etc.)

SORT FIELD PREFIX CONVENTION:
├─ "createdAt"  → ORDER BY created_at ASC
├─ "-createdAt" → ORDER BY created_at DESC  (prefix "-" = descending)
├─ "name"       → ORDER BY name ASC
├─ "-name"      → ORDER BY name DESC
└─ No prefix    → ASC (default)

WHY "-" PREFIX (not separate sortDir param):
├─ Single param: fewer query parameters
├─ Standard: GitHub API, Stripe API, JSON:API all use this convention
├─ Easy to parse: sort.startsWith('-') ? sort.slice(1) : sort
└─ Multiple sorts: sort=-createdAt,name (comma-separated, future)
```

---

## 6. PaginatedResponse — Standardized List Output

```typescript
// src/search/dto/paginated-response.dto.ts

export class PaginatedResponse<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;

  constructor(data: T[], total: number, limit: number, offset: number) {
    this.data = data;
    this.total = total;
    this.limit = limit;
    this.offset = offset;
    this.hasMore = offset + data.length < total;
  }
}

export class CursorPaginatedResponse<T> {
  data: T[];
  nextCursor: string | null;
  hasMore: boolean;

  constructor(data: T[], limit: number, cursorFn: (item: T) => string) {
    this.hasMore = data.length > limit;
    this.data = this.hasMore ? data.slice(0, limit) : data;
    this.nextCursor = this.hasMore ? cursorFn(this.data[this.data.length - 1]) : null;
  }
}

export class FacetedPaginatedResponse<T> extends PaginatedResponse<T> {
  facets: Record<string, Record<string, number>>;

  constructor(
    data: T[],
    total: number,
    limit: number,
    offset: number,
    facets: Record<string, Record<string, number>>,
  ) {
    super(data, total, limit, offset);
    this.facets = facets;
  }
}
```

```
RESPONSE EXAMPLES:

OFFSET-BASED:
{
  "data": [{ "id": "audit1", ... }, { "id": "audit2", ... }],
  "total": 1547,
  "limit": 25,
  "offset": 0,
  "hasMore": true
}

CURSOR-BASED:
{
  "data": [{ "id": "log1", ... }, { "id": "log2", ... }],
  "nextCursor": "eyJpZCI6ImxvZzI1IiwiY3JlYXRlZEF0IjoiMjAyNi0xMC0yNVQxMDowMDowMFoifQ==",
  "hasMore": true
}

FACETED:
{
  "data": [{ "id": "audit1", "category": "AUTH", ... }],
  "total": 1547,
  "limit": 25,
  "offset": 0,
  "hasMore": true,
  "facets": {
    "category": { "AUTH": 523, "BILLING": 312, "MEMBER": 201, "TOOL": 156, "SYSTEM": 355 },
    "severity": { "INFO": 1200, "WARN": 250, "ERROR": 80, "CRITICAL": 17 }
  }
}
```

---

## 7. FilterBuilder — Type-Safe Where Construction

```typescript
// src/search/filter-builder.service.ts

import { Injectable } from '@nestjs/common';

export type FilterOperator =
  | 'equals'
  | 'in'
  | 'contains'     // ILIKE %value%
  | 'startsWith'   // ILIKE value%
  | 'gte'          // >=
  | 'lte'          // <=
  | 'gt'           // >
  | 'lt';          // <

export interface FilterFieldConfig {
  field: string;           // Prisma model field name
  column?: string;         // DB column if different from field
  operator: FilterOperator;
  type: 'string' | 'number' | 'boolean' | 'date' | 'enum' | 'uuid';
  enumValues?: string[];   // For enum validation
  array?: boolean;         // Accepts comma-separated for "in" operator
}

export interface EntityFilterConfig {
  entity: string;
  filters: FilterFieldConfig[];
}

@Injectable()
export class FilterBuilderService {
  buildWhere(
    config: EntityFilterConfig,
    queryParams: Record<string, string | undefined>,
  ): Record<string, unknown> {
    const where: Record<string, unknown> = {};

    for (const filter of config.filters) {
      const raw = queryParams[filter.field];
      if (raw === undefined || raw === '') continue;

      const value = this.parseValue(raw, filter);
      if (value === null) continue; // Invalid value, skip silently

      switch (filter.operator) {
        case 'equals':
          where[filter.field] = value;
          break;
        case 'in':
          where[filter.field] = { in: Array.isArray(value) ? value : [value] };
          break;
        case 'contains':
          where[filter.field] = { contains: value as string, mode: 'insensitive' };
          break;
        case 'startsWith':
          where[filter.field] = { startsWith: value as string, mode: 'insensitive' };
          break;
        case 'gte':
          where[filter.field] = { ...(where[filter.field] as object || {}), gte: value };
          break;
        case 'lte':
          where[filter.field] = { ...(where[filter.field] as object || {}), lte: value };
          break;
        case 'gt':
          where[filter.field] = { ...(where[filter.field] as object || {}), gt: value };
          break;
        case 'lt':
          where[filter.field] = { ...(where[filter.field] as object || {}), lt: value };
          break;
      }
    }

    return where;
  }

  private parseValue(
    raw: string,
    config: FilterFieldConfig,
  ): unknown {
    switch (config.type) {
      case 'string':
      case 'uuid':
        return raw;
      case 'number':
        const num = Number(raw);
        return Number.isFinite(num) ? num : null;
      case 'boolean':
        return raw === 'true' ? true : raw === 'false' ? false : null;
      case 'date':
        const d = new Date(raw);
        return isNaN(d.getTime()) ? null : d;
      case 'enum':
        if (config.enumValues && !config.enumValues.includes(raw)) return null;
        return raw;
      default:
        return raw;
    }
  }
}
```

```
USAGE IN A CONTROLLER:

@Get()
async listAuditLogs(
  @Query() pagination: OffsetPaginationQueryDto,
  @Query() sortQuery: SortQueryDto,
  @Query() searchQuery: SearchQueryDto,
  @Query() filterParams: AuditLogFilterDto,  // Entity-specific DTO
): Promise<FacetedPaginatedResponse<AuditLogDto>> {
  return this.auditService.list(pagination, sortQuery, searchQuery, filterParams);
}

// In service:
async list(pagination, sortQuery, searchQuery, filterParams) {
  const where = this.filterBuilder.buildWhere(AUDIT_LOG_FILTER_CONFIG, filterParams);
  const orderBy = this.sortBuilder.buildOrderBy(AUDIT_LOG_SORT_CONFIG, sortQuery.sort);

  // Add search condition
  if (searchQuery.search) {
    where.AND = [...(where.AND || []), this.searchService.buildSearchWhere('auditLog', searchQuery.search)];
  }

  const [data, total, facets] = await Promise.all([
    this.prisma.auditLog.findMany({ where, orderBy, ...pagination }),
    this.prisma.auditLog.count({ where }),
    this.facetService.getCounts('auditLog', where, ['category', 'severity']),
  ]);

  return new FacetedPaginatedResponse(data, total, pagination.limit, pagination.offset, facets);
}
```

---

## 8. SortBuilder — Validated Sort Fields

```typescript
// src/search/sort-builder.service.ts

import { Injectable, BadRequestException } from '@nestjs/common';

export interface SortFieldConfig {
  field: string;         // Query param value (e.g., "createdAt")
  column: string;        // Prisma field name (e.g., "createdAt")
  defaultDirection?: 'asc' | 'desc';
}

export interface EntitySortConfig {
  entity: string;
  fields: SortFieldConfig[];
  defaultSort: { field: string; direction: 'asc' | 'desc' };
}

@Injectable()
export class SortBuilderService {
  buildOrderBy(
    config: EntitySortConfig,
    sortParam?: string,
  ): Record<string, 'asc' | 'desc'> {
    if (!sortParam) {
      return { [config.defaultSort.field]: config.defaultSort.direction };
    }

    const descending = sortParam.startsWith('-');
    const fieldName = descending ? sortParam.slice(1) : sortParam;

    // CRITICAL: Validate against whitelist (prevents SQL injection)
    const allowed = config.fields.find((f) => f.field === fieldName);
    if (!allowed) {
      throw new BadRequestException(
        `Invalid sort field: "${fieldName}". Allowed: ${config.fields.map((f) => f.field).join(', ')}`,
      );
    }

    const direction = descending
      ? 'desc'
      : allowed.defaultDirection ?? 'asc';

    return { [allowed.column]: direction };
  }
}
```

```
WHY SORT VALIDATION IS CRITICAL:

WITHOUT VALIDATION (current state in most endpoints):
  GET /api/v1/audit-logs?sort=; DROP TABLE audit_logs; --
  → Prisma: orderBy: { "; DROP TABLE audit_logs; --": "asc" }
  → Prisma REJECTS this (field doesn't exist in model) — safe accidentally
  → But: some raw SQL queries pass sort field directly — SQL INJECTION

WITH SortBuilder VALIDATION:
  GET /api/v1/audit-logs?sort=; DROP TABLE audit_logs; --
  → SortBuilder checks whitelist: ["createdAt", "category", "severity"]
  → NOT in whitelist → BadRequestException (400)
  → Prisma never sees the malicious input

DEFENSE IN DEPTH:
├─ Layer 1: SortBuilder whitelist (this module)
├─ Layer 2: Prisma field validation (rejects unknown fields)
├─ Layer 3: PostgreSQL RLS (even if query runs, scoped to tenant)
└─ Layer 4: Statement timeout (kills long queries)
```

---

## 9. Searchable Entity Registry — All 15 Entities

```typescript
// src/search/entity-registry.ts

import { EntityFilterConfig } from './filter-builder.service';
import { EntitySortConfig } from './sort-builder.service';

export interface SearchableEntityConfig {
  entity: string;
  table: string;
  pagination: 'offset' | 'cursor';
  searchStrategy: 'fulltext' | 'trigram' | 'none';
  searchFields?: string[];      // Fields included in full-text/trigram search
  filterConfig: EntityFilterConfig;
  sortConfig: EntitySortConfig;
  facetFields?: string[];       // Fields available for faceted counts
  maxDateRange?: number;        // Max days between from/to filters (cost guard)
  cursorFields?: string[];      // Fields used for cursor encoding
}

export const ENTITY_REGISTRY: SearchableEntityConfig[] = [
  // See Section 19 for complete per-entity specification
];
```

```
ENTITY OVERVIEW (15 searchable entities):

Entity              │ Pagination │ Search    │ Filters                            │ Facets
────────────────────┼────────────┼───────────┼────────────────────────────────────┼─────────────
AuditLog            │ cursor     │ fulltext  │ eventType, category, severity,     │ category,
                    │            │           │ actorId, resourceType, dateRange   │ severity
Organization*       │ offset     │ trigram   │ plan, status                       │ plan, status
User*               │ offset     │ trigram   │ status                             │ status
McpTool             │ offset     │ fulltext  │ status, serviceId                  │ status
BackendService      │ offset     │ trigram   │ status                             │ —
Membership          │ offset     │ none      │ role, userId, orgId                │ role
WebhookEndpoint     │ offset     │ none      │ status                             │ status
WebhookDelivery     │ cursor     │ none      │ status, eventType, endpointId,     │ status
                    │            │           │ dateRange                          │
Invoice             │ offset     │ none      │ status, dateRange                  │ status
LoginEvent          │ cursor     │ none      │ userId, outcome, ipAddress,        │ outcome
                    │            │           │ dateRange                          │
IpAllowlistEntry    │ offset     │ none      │ (org-scoped only)                  │ —
IpBlocklistEntry    │ offset     │ none      │ scope, source, severity            │ scope
DsarRequest         │ offset     │ none      │ status, type, dateRange            │ status, type
ConsentRecord       │ offset     │ none      │ userId, type                       │ type
TenantFeatureOverride│ offset    │ none      │ (org-scoped, small dataset)        │ —

* Platform admin only (cross-tenant, requires BYPASSRLS)

NOTATION:
├─ cursor: cursor-based pagination (large/time-series datasets)
├─ offset: offset-based pagination (small/bounded datasets)
├─ fulltext: tsvector + tsquery with ts_rank (ranking, stemming)
├─ trigram: pg_trgm ILIKE with GIN index (fuzzy, substring)
├─ none: no free-text search, only filter fields
```

---

## 10. Full-Text Search — tsvector + tsquery

```sql
-- Migration: add_fulltext_search_columns.sql

-- Audit logs: search across description, actor email, resource name
ALTER TABLE audit_logs ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(event_type, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(actor_email, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(resource_type, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'C')
  ) STORED;

CREATE INDEX idx_audit_logs_search ON audit_logs USING GIN (search_vector);

-- MCP tools: search across name and description
ALTER TABLE mcp_tools ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B')
  ) STORED;

CREATE INDEX idx_mcp_tools_search ON mcp_tools USING GIN (search_vector);
```

```typescript
// src/search/search.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

interface FullTextSearchResult {
  whereClause: string;
  rankExpression: string;
  params: unknown[];
}

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  buildFullTextQuery(searchTerm: string): { tsquery: string } {
    // Sanitize and convert to tsquery format
    const sanitized = searchTerm
      .replace(/[^\w\s]/g, ' ')  // Remove special chars
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => `${word}:*`)  // Prefix matching
      .join(' & ');                 // AND operator

    return { tsquery: sanitized };
  }

  async searchAuditLogs(
    prisma: PrismaService,
    searchTerm: string,
    filters: Record<string, unknown>,
    limit: number,
    cursor?: { id: string; createdAt: Date },
  ) {
    const { tsquery } = this.buildFullTextQuery(searchTerm);

    const results = await prisma.$queryRaw`
      SELECT
        id, event_type, category, severity, actor_id, actor_email,
        resource_type, resource_id, description, metadata,
        created_at,
        ts_rank(search_vector, to_tsquery('english', ${tsquery})) AS rank,
        ts_headline('english', description,
          to_tsquery('english', ${tsquery}),
          'StartSel=<mark>, StopSel=</mark>, MaxWords=35, MinWords=15'
        ) AS highlight
      FROM audit_logs
      WHERE search_vector @@ to_tsquery('english', ${tsquery})
        AND organization_id = current_setting('app.current_org_id')::uuid
        ${cursor ? Prisma.sql`AND (created_at, id) < (${cursor.createdAt}, ${cursor.id})` : Prisma.empty}
      ORDER BY rank DESC, created_at DESC
      LIMIT ${limit + 1}
    `;

    return results;
  }

  async searchMcpTools(
    prisma: PrismaService,
    searchTerm: string,
    filters: Record<string, unknown>,
    limit: number,
    offset: number,
  ) {
    const { tsquery } = this.buildFullTextQuery(searchTerm);

    const results = await prisma.$queryRaw`
      SELECT
        id, name, description, status, service_id,
        created_at, updated_at,
        ts_rank(search_vector, to_tsquery('english', ${tsquery})) AS rank,
        ts_headline('english', description,
          to_tsquery('english', ${tsquery}),
          'StartSel=<mark>, StopSel=</mark>, MaxWords=35, MinWords=15'
        ) AS highlight
      FROM mcp_tools
      WHERE search_vector @@ to_tsquery('english', ${tsquery})
        AND organization_id = current_setting('app.current_org_id')::uuid
        AND deleted_at IS NULL
      ORDER BY rank DESC, name ASC
      LIMIT ${limit} OFFSET ${offset}
    `;

    return results;
  }
}
```

```
FULL-TEXT SEARCH FEATURES:

WEIGHTS (A > B > C > D):
├─ A: event_type / name       — exact matches rank highest
├─ B: actor_email / resource   — contextual fields
├─ C: description              — body text
└─ D: (unused)                 — lowest weight

QUERY SYNTAX:
├─ "login"         → login:* (prefix match)
├─ "login failed"  → login:* & failed:* (AND both)
├─ (no OR support for users — internal safety)

ts_headline HIGHLIGHTING:
├─ Returns: "User <mark>login</mark> <mark>failed</mark> from IP 10.0.0.1"
├─ Frontend renders <mark> as highlighted text
├─ MaxWords=35: context window around match
├─ Secure: ts_headline HTML-encodes other content

GENERATED COLUMN:
├─ search_vector is STORED GENERATED → auto-updated on INSERT/UPDATE
├─ No trigger needed (PostgreSQL 12+ feature)
├─ Cost: ~8 bytes per unique word in document
├─ Partition-safe: works with partitioned audit_logs table
└─ GIN index size: ~10-15% of source text size
```

---

## 11. Trigram Fuzzy Search — pg_trgm

```sql
-- Already created in database-operations-plan:
-- CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- GIN indexes for trigram search (already planned):
CREATE INDEX idx_users_name_trgm ON users USING GIN (name gin_trgm_ops);
CREATE INDEX idx_users_email_trgm ON users USING GIN (email gin_trgm_ops);
CREATE INDEX idx_organizations_name_trgm ON organizations USING GIN (name gin_trgm_ops);
CREATE INDEX idx_backend_services_name_trgm ON backend_services USING GIN (name gin_trgm_ops);
```

```typescript
// In SearchService:

buildTrigramQuery(
  field: string,
  searchTerm: string,
): Record<string, unknown> {
  // Prisma's contains with mode: 'insensitive' generates ILIKE
  // With pg_trgm GIN index, ILIKE is index-accelerated
  return {
    [field]: {
      contains: searchTerm,
      mode: 'insensitive' as const,
    },
  };
}

buildMultiFieldTrigramQuery(
  fields: string[],
  searchTerm: string,
): Record<string, unknown> {
  // OR across multiple fields
  return {
    OR: fields.map((field) => ({
      [field]: {
        contains: searchTerm,
        mode: 'insensitive' as const,
      },
    })),
  };
}
```

```
TRIGRAM vs FULL-TEXT — WHEN TO USE WHICH:

TRIGRAM (pg_trgm):
├─ Short text fields: names, emails, slugs (< 200 chars)
├─ Substring matching: "ohn" matches "John" (ILIKE '%ohn%')
├─ Case-insensitive: automatic with 'insensitive' mode
├─ No stemming: "running" does NOT match "run"
├─ Typo-tolerant: similarity() function for fuzzy matching
├─ Prisma-native: uses Prisma's contains filter (no raw SQL)
└─ Used for: User.name, User.email, Organization.name, BackendService.name

FULL-TEXT (tsvector):
├─ Long text fields: descriptions, metadata (> 200 chars)
├─ Word-boundary matching: "login" matches "user login event"
├─ Stemming: "running" MATCHES "run" (English stemmer)
├─ Ranking: ts_rank scores relevance (more matches = higher rank)
├─ Highlighting: ts_headline shows context around match
├─ Requires raw SQL: Prisma doesn't support tsvector natively
└─ Used for: AuditLog.description+metadata, McpTool.name+description

EXAMPLE:

Search term: "stripe"

TRIGRAM on Organization.name:
  WHERE name ILIKE '%stripe%'
  → Matches: "Stripe Inc", "My Stripe Test Org", "Stripe-connected"

FULL-TEXT on AuditLog.search_vector:
  WHERE search_vector @@ to_tsquery('english', 'stripe:*')
  → Matches: "Stripe webhook processed", "Payment via Stripe failed"
  → Ranked: events with "Stripe" in event_type rank higher than in description
```

---

## 12. Cursor-Based Pagination

```typescript
// src/search/cursor.service.ts

export interface CursorPayload {
  id: string;
  createdAt: string; // ISO date string
}

export class CursorService {
  static encode(payload: CursorPayload): string {
    return Buffer.from(JSON.stringify(payload)).toString('base64url');
  }

  static decode(cursor: string): CursorPayload | null {
    try {
      const json = Buffer.from(cursor, 'base64url').toString('utf-8');
      const payload = JSON.parse(json);
      if (!payload.id || !payload.createdAt) return null;
      return payload;
    } catch {
      return null;
    }
  }

  static buildCursorWhere(
    cursor: CursorPayload,
    direction: 'forward' | 'backward' = 'forward',
  ): Record<string, unknown> {
    // Keyset pagination: (createdAt, id) < (cursor.createdAt, cursor.id)
    // This is more efficient than OFFSET because it uses the index directly
    const op = direction === 'forward' ? 'lt' : 'gt';

    return {
      OR: [
        { createdAt: { [op]: new Date(cursor.createdAt) } },
        {
          createdAt: { equals: new Date(cursor.createdAt) },
          id: { [op]: cursor.id },
        },
      ],
    };
  }
}
```

```
CURSOR PAGINATION — HOW IT WORKS:

Request 1: GET /api/v1/audit-logs?limit=25
  → Query: SELECT ... ORDER BY created_at DESC, id DESC LIMIT 26
  → Returns 26 rows → hasMore = true, take first 25
  → Cursor: encode({ id: "row25_id", createdAt: "2026-10-25T10:00:00Z" })
  → Response: { data: [...25], nextCursor: "eyJ...", hasMore: true }

Request 2: GET /api/v1/audit-logs?limit=25&after=eyJ...
  → Decode cursor: { id: "row25_id", createdAt: "2026-10-25T10:00:00Z" }
  → Query: SELECT ... WHERE (created_at, id) < ('2026-10-25T10:00:00Z', 'row25_id')
            ORDER BY created_at DESC, id DESC LIMIT 26
  → Uses index: @@index([createdAt(sort: Desc), id(sort: Desc)])
  → Constant time regardless of how deep we paginate

WHY limit + 1:
├─ Fetch limit + 1 rows
├─ If count == limit + 1: there are more → hasMore = true, return first limit rows
├─ If count <= limit: no more → hasMore = false, return all rows
├─ Avoids a separate COUNT query (expensive on large tables)

INDEX REQUIRED:
├─ @@index([createdAt(sort: Desc), id(sort: Desc)])
├─ This composite index supports the keyset comparison efficiently
├─ Without it: full table scan + sort = slow
└─ Most time-series tables already have this index (audit, login, webhook)

CURSOR vs OFFSET COMPARISON:

                │ Offset              │ Cursor
────────────────┼─────────────────────┼──────────────────────
Page 1          │ OFFSET 0 → fast     │ No cursor → fast
Page 100        │ OFFSET 2475 → OK    │ WHERE < cursor → fast
Page 10000      │ OFFSET 249975 → SLOW│ WHERE < cursor → fast
"Jump to page"  │ ✅ OFFSET = (page-1)*limit │ ❌ Can't jump
Total count     │ ✅ COUNT(*) for total│ ❌ No total (expensive)
Consistency     │ ❌ Inserts shift pages│ ✅ Stable (keyset)
UI pattern      │ Page numbers         │ "Load more" / infinite scroll
```

---

## 13. Faceted Counts for Filter UIs

```typescript
// src/search/facet.service.ts

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

@Injectable()
export class FacetService {
  constructor(private readonly prisma: PrismaService) {}

  async getCounts(
    model: string,
    baseWhere: Record<string, unknown>,
    facetFields: string[],
  ): Promise<Record<string, Record<string, number>>> {
    const facets: Record<string, Record<string, number>> = {};

    // Run facet queries in parallel
    await Promise.all(
      facetFields.map(async (field) => {
        const groups = await (this.prisma as any)[model].groupBy({
          by: [field],
          where: baseWhere,
          _count: { [field]: true },
        });

        facets[field] = {};
        for (const group of groups) {
          const key = String(group[field]);
          facets[field][key] = group._count[field];
        }
      }),
    );

    return facets;
  }
}
```

```
FACETED COUNTS — WHAT AND WHY:

WHAT: counts of records grouped by a filter field
  → "AUTH: 523, BILLING: 312, MEMBER: 201"

WHY: the filter sidebar shows available options WITH counts
  → User sees which filters have data before clicking
  → Empty categories can be hidden or grayed out

WHERE USED:
├─ Audit log: category (AUTH/BILLING/MEMBER/TOOL/SYSTEM), severity (INFO/WARN/ERROR/CRITICAL)
├─ Organization: plan (FREE/STARTER/PRO/ENTERPRISE), status (ACTIVE/SUSPENDED/DELETED)
├─ User: status (ACTIVE/SUSPENDED/DEACTIVATED)
├─ Login events: outcome (SUCCESS/FAILURE/BLOCKED)
├─ DSAR requests: status (PENDING/IN_PROGRESS/COMPLETED), type (ACCESS/ERASURE/PORTABILITY)
├─ Webhook delivery: status (PENDING/SUCCESS/FAILED)
└─ IP blocklist: scope (GLOBAL/TENANT)

PERFORMANCE:
├─ GROUP BY on indexed enum column: fast (<10ms for <100K rows)
├─ Run in PARALLEL with main data query (Promise.all)
├─ NOT cached (facets change with every filter change)
├─ Cost: 1 extra query per facet field (2-3 facets = 2-3 extra queries)
├─ Alternative: single query with multiple COUNT(CASE WHEN ...) (1 query, more complex)
└─ At our scale: parallel groupBy is simpler and fast enough
```

---

## 14. Typeahead / Autocomplete Service

```typescript
// src/search/typeahead.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { CacheService } from '../redis/cache.service';

interface TypeaheadConfig {
  model: string;
  searchField: string;
  displayFields: string[];
  limit: number;
  minLength: number;
  cacheTtl: number;        // seconds
}

const TYPEAHEAD_CONFIGS: Record<string, TypeaheadConfig> = {
  user: {
    model: 'user',
    searchField: 'email',
    displayFields: ['id', 'email', 'name'],
    limit: 10,
    minLength: 3,
    cacheTtl: 60,
  },
  organization: {
    model: 'organization',
    searchField: 'name',
    displayFields: ['id', 'name', 'slug', 'plan'],
    limit: 10,
    minLength: 2,
    cacheTtl: 60,
  },
  mcpTool: {
    model: 'mcpTool',
    searchField: 'name',
    displayFields: ['id', 'name', 'description'],
    limit: 10,
    minLength: 2,
    cacheTtl: 30,
  },
};

@Injectable()
export class TypeaheadService {
  private readonly logger = new Logger(TypeaheadService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
  ) {}

  async suggest(
    entity: string,
    query: string,
  ): Promise<Array<Record<string, unknown>>> {
    const config = TYPEAHEAD_CONFIGS[entity];
    if (!config) return [];
    if (query.length < config.minLength) return [];

    const cacheKey = `typeahead:${entity}:${query.toLowerCase().slice(0, 20)}`;
    return this.cache.getOrSet(cacheKey, config.cacheTtl, async () => {
      const select: Record<string, boolean> = {};
      for (const field of config.displayFields) {
        select[field] = true;
      }

      return (this.prisma as any)[config.model].findMany({
        where: {
          [config.searchField]: {
            contains: query,
            mode: 'insensitive',
          },
          ...(config.model === 'user' || config.model === 'mcpTool'
            ? { deletedAt: null }
            : {}),
        },
        select,
        take: config.limit,
        orderBy: { [config.searchField]: 'asc' },
      });
    });
  }
}
```

```
TYPEAHEAD ENDPOINTS:

GET /api/v1/search/typeahead/users?q=bas         → [{ id, email, name }]
GET /api/v1/search/typeahead/organizations?q=ac   → [{ id, name, slug, plan }]
GET /api/v1/search/typeahead/tools?q=we           → [{ id, name, description }]

FRONTEND DEBOUNCE:
├─ 300ms debounce on keystroke
├─ Min 2-3 chars before sending request
├─ Cancel previous request on new keystroke (AbortController)
├─ Show loading spinner while fetching
├─ Cache results client-side (same query = cached response)

RATE LIMITING:
├─ Typeahead endpoints: 30 requests/min per user (separate from CRUD)
├─ Why: fast typing can generate many requests even with debounce
└─ Response: 429 Too Many Requests (frontend shows cached results)
```

---

## 15. Query Cost Guard — Preventing Unbounded Queries

```typescript
// src/search/query-cost-guard.service.ts

import { Injectable, BadRequestException, Logger } from '@nestjs/common';

export interface QueryCostConfig {
  entity: string;
  requireDateRange: boolean;        // Must have from/to filter
  maxDateRangeDays: number;          // Max span between from and to
  requireAtLeastOneFilter: boolean;  // Can't list with zero filters
  maxResultLimit: number;            // Hard max for limit param
}

const COST_CONFIGS: Record<string, QueryCostConfig> = {
  auditLog: {
    entity: 'auditLog',
    requireDateRange: false,
    maxDateRangeDays: 90,         // Max 90-day window
    requireAtLeastOneFilter: false,
    maxResultLimit: 100,
  },
  loginEvent: {
    entity: 'loginEvent',
    requireDateRange: false,
    maxDateRangeDays: 90,
    requireAtLeastOneFilter: false,
    maxResultLimit: 100,
  },
  webhookDelivery: {
    entity: 'webhookDelivery',
    requireDateRange: false,
    maxDateRangeDays: 30,
    requireAtLeastOneFilter: true,  // Must filter by endpointId
    maxResultLimit: 100,
  },
};

@Injectable()
export class QueryCostGuardService {
  private readonly logger = new Logger(QueryCostGuardService.name);

  validate(entity: string, filters: Record<string, unknown>): void {
    const config = COST_CONFIGS[entity];
    if (!config) return; // No cost guard for this entity

    // Check date range
    if (filters['from'] && filters['to']) {
      const from = new Date(filters['from'] as string);
      const to = new Date(filters['to'] as string);
      const days = (to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24);

      if (days > config.maxDateRangeDays) {
        throw new BadRequestException(
          `Date range too wide: ${Math.round(days)} days. Maximum: ${config.maxDateRangeDays} days.`,
        );
      }
      if (days < 0) {
        throw new BadRequestException(`"from" must be before "to".`);
      }
    }

    // Check required filters
    if (config.requireAtLeastOneFilter) {
      const hasFilter = Object.values(filters).some((v) => v !== undefined && v !== '');
      if (!hasFilter) {
        throw new BadRequestException(
          `At least one filter is required for ${entity} queries.`,
        );
      }
    }
  }
}
```

```
QUERY COST TIERS:

CHEAP (no guard):
├─ Small tables: WebhookEndpoint (<100 per org), IpAllowlistEntry (<50)
├─ Filtered by org (RLS): TenantFeatureOverride, ConsentRecord
└─ Always bounded: BillingProduct (4 items), PaymentMethod (<10)

MODERATE (date range cap):
├─ AuditLog: max 90-day window (monthly partitions help)
├─ LoginEvent: max 90-day window
├─ WebhookDelivery: max 30-day window + require endpointId

EXPENSIVE (special handling):
├─ Platform admin cross-tenant search: always paginated, max 100 per page
├─ Data export: uses read replica + BullMQ job (not direct query)
├─ PII scan: BullMQ job (never direct API)

STATEMENT TIMEOUT (Database Operations plan):
├─ Per-plan tier: FREE=15s, STARTER/PRO=30s, ENTERPRISE=60s
├─ If query exceeds timeout: PostgreSQL kills it
├─ Error returned: "Query timed out. Please narrow your search."
└─ This is the last line of defense against expensive queries
```

---

## 16. Search Result Caching

```
CACHING STRATEGY:

WHAT TO CACHE:
├─ Typeahead results: short TTL (30-60s), high hit rate
├─ Faceted counts: short TTL (30s), expensive to recompute
├─ Platform admin overview stats: medium TTL (5min)
└─ NOT cached: regular list queries (too many variations, stale risk)

WHY NOT CACHE LIST QUERIES:
├─ Cache key explosion: each unique filter+sort+page = unique key
├─ Stale data: user creates record, next query should show it
├─ RLS: cache must be org-scoped (can't share across tenants)
├─ Overhead: cache invalidation on every write to the table
└─ PostgreSQL is fast enough: sub-100ms for indexed queries

CACHE KEY PATTERN:
├─ typeahead:{entity}:{query_prefix}  → TTL 30-60s
├─ facets:{entity}:{orgId}:{filterHash} → TTL 30s
├─ platform:stats:overview            → TTL 5min
└─ All under search: Redis key namespace

INVALIDATION:
├─ Typeahead: TTL-based only (30-60s, acceptable staleness)
├─ Facets: TTL-based (30s — user clicks filter, gets fresh counts)
├─ Platform stats: TTL-based (5min — admin dashboard refresh)
└─ No explicit invalidation needed (short TTLs handle staleness)
```

---

## 17. Search-Specific Rate Limiting

```
SEARCH RATE LIMITS (separate from standard CRUD):

Endpoint Pattern              │ Rate Limit     │ Why
──────────────────────────────┼────────────────┼────────────────────────────
GET /api/v1/*/typeahead/*     │ 30/min/user    │ Fast typing, debounce
GET /api/v1/*/search (POST)   │ 20/min/user    │ Expensive queries
GET /api/v1/audit-logs        │ 30/min/user    │ Full-text + partitions
GET /api/v1/platform/*        │ 30/min/user    │ Cross-tenant (expensive)
GET /api/v1/* (other lists)   │ 60/min/user    │ Standard list endpoints

IMPLEMENTATION:
├─ Uses existing rate limiting from API Gateway plan
├─ @RateLimit({ points: 30, duration: 60 }) on search controllers
├─ Redis sliding window (ZSET) — already implemented in Redis Operations plan
├─ Key: rate:search:{userId}
└─ Response: 429 Too Many Requests with Retry-After header

WHY SEPARATE RATE LIMITS:
├─ Search queries are 10-100x more expensive than GET by ID
├─ ILIKE with pg_trgm: ~5-50ms (vs ~1ms for primary key lookup)
├─ Full-text with tsvector: ~10-100ms (depending on corpus size)
├─ Faceted counts: ~5-20ms per facet field
├─ Without separate limits: one user spamming search slows everyone
└─ With separate limits: search abuse is throttled independently
```

---

## 18. Search Indexes — Complete Registry

```
FULL-TEXT SEARCH INDEXES (GIN on tsvector — new):

Table           │ Column          │ Index Name                │ Weighted Fields
────────────────┼─────────────────┼───────────────────────────┼──────────────────
audit_logs      │ search_vector   │ idx_audit_logs_search     │ A:event_type, B:actor_email+resource_type, C:description
mcp_tools       │ search_vector   │ idx_mcp_tools_search      │ A:name, B:description

TRIGRAM INDEXES (GIN with gin_trgm_ops):

Table           │ Column │ Index Name                      │ Purpose
────────────────┼────────┼─────────────────────────────────┼──────────────
users           │ name   │ idx_users_name_trgm             │ Fuzzy name search (planned in DB Ops)
users           │ email  │ idx_users_email_trgm            │ Email search
organizations   │ name   │ idx_organizations_name_trgm     │ Org name search
backend_services│ name   │ idx_backend_services_name_trgm  │ Service name search

JSONB INDEXES (GIN — already planned):

Table       │ Column   │ Index Name                  │ Purpose
────────────┼──────────┼─────────────────────────────┼──────────────
audit_logs  │ metadata │ idx_audit_logs_metadata_gin │ JSONB path queries
audit_logs  │ changes  │ idx_audit_logs_changes_gin  │ JSONB path queries

COMPOSITE INDEXES (for cursor pagination — already planned):

Table               │ Columns                          │ Purpose
────────────────────┼──────────────────────────────────┼────────────────
audit_logs          │ [org_id, created_at DESC, id DESC]│ Cursor pagination
login_events        │ [user_id, created_at DESC]       │ Cursor pagination
webhook_deliveries  │ [endpoint_id, created_at DESC]   │ Cursor pagination

NEW INDEXES (this plan adds):

1. idx_audit_logs_search      — GIN on tsvector (full-text)
2. idx_mcp_tools_search       — GIN on tsvector (full-text)
3. idx_users_email_trgm       — GIN trigram on email
4. idx_organizations_name_trgm— GIN trigram on name
5. idx_backend_services_name_trgm — GIN trigram on name

TOTAL: 5 new indexes (all GIN — write overhead is acceptable for search performance)

INDEX WRITE OVERHEAD:
├─ GIN indexes are updated on INSERT/UPDATE (not just read)
├─ Cost: ~10-20% slower writes on indexed columns
├─ Acceptable: search-indexed tables are read-heavy (100:1 read:write)
├─ tsvector GENERATED STORED: recomputed on every row update
├─ Mitigation: only 5 tables get new GIN indexes
└─ Monitor: pg_stat_user_indexes for index usage (drop unused after 90 days)
```

---

## 19. Per-Entity Filter, Sort & Search Specification

```
1. AUDIT LOG

Filters:
├─ eventType      │ equals  │ enum (AuthEvent + AuditCategory)
├─ category       │ equals  │ enum (AUTH, BILLING, MEMBER, TOOL, SYSTEM, SECURITY)
├─ severity       │ equals  │ enum (INFO, WARN, ERROR, CRITICAL)
├─ actorId        │ equals  │ uuid
├─ resourceType   │ equals  │ string
├─ resourceId     │ equals  │ string
├─ from           │ gte     │ date (createdAt >= from)
└─ to             │ lte     │ date (createdAt <= to)

Sort: createdAt (default DESC), category, severity
Search: fulltext on search_vector (event_type, actor_email, resource_type, description)
Facets: category, severity
Pagination: cursor (createdAt + id)
Cost guard: max 90-day date range


2. ORGANIZATION (Platform Admin)

Filters:
├─ plan           │ equals  │ enum (FREE, STARTER, PRO, ENTERPRISE)
├─ status         │ equals  │ enum (ACTIVE, SUSPENDED, DELETED)
├─ from           │ gte     │ date (createdAt >= from)
└─ to             │ lte     │ date (createdAt <= to)

Sort: createdAt (default DESC), name
Search: trigram on name + slug
Facets: plan, status
Pagination: offset (pageSize=25)
Access: platform admin only (BYPASSRLS)


3. USER (Platform Admin)

Filters:
├─ status         │ equals  │ enum (ACTIVE, SUSPENDED, DEACTIVATED)
├─ from           │ gte     │ date (createdAt >= from)
└─ to             │ lte     │ date (createdAt <= to)

Sort: createdAt (default DESC), email, name
Search: trigram on email + name
Facets: status
Pagination: offset (pageSize=25)
Access: platform admin only


4. MCP TOOL

Filters:
├─ status         │ equals  │ string (published, draft, archived)
└─ serviceId      │ equals  │ uuid (BackendService)

Sort: createdAt (default DESC), name, updatedAt
Search: fulltext on search_vector (name, description)
Facets: status
Pagination: offset (limit=25, max 100)


5. BACKEND SERVICE

Filters:
├─ status         │ equals  │ string (active, inactive)

Sort: createdAt (default DESC), name
Search: trigram on name
Pagination: offset (limit=25)


6. MEMBERSHIP (Org Admin)

Filters:
├─ role           │ equals  │ enum (OWNER, ADMIN, MEMBER, VIEWER)

Sort: createdAt (default DESC), role
Search: none (use User search separately)
Facets: role
Pagination: offset (limit=25)


7. WEBHOOK ENDPOINT

Sort: createdAt (default DESC)
Search: none (small dataset per org)
Pagination: offset (limit=25)


8. WEBHOOK DELIVERY

Filters:
├─ status         │ equals  │ string (pending, success, failed)
├─ eventType      │ equals  │ string
├─ endpointId     │ equals  │ uuid (required)
├─ from           │ gte     │ date
└─ to             │ lte     │ date

Sort: createdAt (default DESC)
Facets: status
Pagination: cursor (createdAt + id)
Cost guard: max 30-day range, require endpointId


9. INVOICE

Filters:
├─ status         │ equals  │ string (draft, open, paid, void)
├─ from           │ gte     │ date
└─ to             │ lte     │ date

Sort: createdAt (default DESC)
Facets: status
Pagination: offset (limit=25)


10. LOGIN EVENT

Filters:
├─ userId         │ equals  │ uuid
├─ outcome        │ equals  │ enum (SUCCESS, FAILURE, BLOCKED)
├─ ipAddress      │ equals  │ string
├─ from           │ gte     │ date
└─ to             │ lte     │ date

Sort: createdAt (default DESC)
Facets: outcome
Pagination: cursor (createdAt + id)
Cost guard: max 90-day range


11. IP BLOCKLIST ENTRY

Filters:
├─ scope          │ equals  │ enum (GLOBAL, TENANT)
├─ source         │ equals  │ enum (BlocklistSource)
└─ severity       │ equals  │ enum (BlockSeverity)

Sort: createdAt (default DESC), expiresAt
Facets: scope
Pagination: offset (limit=25)


12. DSAR REQUEST

Filters:
├─ status         │ equals  │ enum (PENDING, IN_PROGRESS, COMPLETED, REJECTED)
├─ type           │ equals  │ enum (ACCESS, ERASURE, PORTABILITY, RECTIFICATION)
├─ from           │ gte     │ date
└─ to             │ lte     │ date

Sort: createdAt (default DESC), dueAt
Facets: status, type
Pagination: offset (limit=25)


13. CONSENT RECORD

Filters:
├─ userId         │ equals  │ uuid
└─ type           │ equals  │ enum (ConsentType)

Sort: createdAt (default DESC)
Facets: type
Pagination: offset (limit=25)


14-15. TENANT OVERRIDES (Feature + Quota)

Filters: none (org-scoped, small dataset)
Sort: createdAt (default DESC)
Pagination: none (return all, typically <50 per org)
```

---

## 20. Frontend Integration — Ant Design Table + Search

```typescript
// Frontend: src/hooks/useSearchableTable.ts
// Reusable hook for Ant Design Table with search, filter, sort, pagination

import { useState, useCallback, useEffect } from 'react';
import { TablePaginationConfig, SorterResult, FilterValue } from 'antd/es/table/interface';
import { useDebounce } from './useDebounce';

interface UseSearchableTableOptions<T> {
  fetchFn: (params: SearchParams) => Promise<PaginatedResponse<T>>;
  defaultSort?: string;
  defaultLimit?: number;
}

interface SearchParams {
  limit: number;
  offset: number;
  sort?: string;
  search?: string;
  [key: string]: string | number | undefined;
}

interface PaginatedResponse<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  facets?: Record<string, Record<string, number>>;
}

export function useSearchableTable<T extends { id: string }>(
  options: UseSearchableTableOptions<T>,
) {
  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState<Record<string, Record<string, number>>>({});
  const [searchText, setSearchText] = useState('');
  const [filters, setFilters] = useState<Record<string, string | undefined>>({});
  const [pagination, setPagination] = useState({ current: 1, pageSize: options.defaultLimit ?? 25 });
  const [sort, setSort] = useState(options.defaultSort ?? '-createdAt');

  const debouncedSearch = useDebounce(searchText, 300);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const params: SearchParams = {
        limit: pagination.pageSize,
        offset: (pagination.current - 1) * pagination.pageSize,
        sort,
        search: debouncedSearch || undefined,
        ...filters,
      };
      const result = await options.fetchFn(params);
      setData(result.data);
      setTotal(result.total);
      if (result.facets) setFacets(result.facets);
    } finally {
      setLoading(false);
    }
  }, [pagination, sort, debouncedSearch, filters]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const handleTableChange = (
    pag: TablePaginationConfig,
    tableFilters: Record<string, FilterValue | null>,
    sorter: SorterResult<T> | SorterResult<T>[],
  ) => {
    setPagination({ current: pag.current ?? 1, pageSize: pag.pageSize ?? 25 });

    if (!Array.isArray(sorter) && sorter.field) {
      const dir = sorter.order === 'descend' ? '-' : '';
      setSort(`${dir}${String(sorter.field)}`);
    }

    const newFilters: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(tableFilters)) {
      newFilters[key] = value?.[0]?.toString();
    }
    setFilters(newFilters);
  };

  return {
    data,
    loading,
    total,
    facets,
    searchText,
    setSearchText,
    pagination: { ...pagination, total },
    handleTableChange,
    refresh: fetchData,
  };
}
```

```
ANT DESIGN TABLE INTEGRATION:

const AuditLogTable = () => {
  const {
    data, loading, total, facets,
    searchText, setSearchText,
    pagination, handleTableChange,
  } = useSearchableTable<AuditLog>({
    fetchFn: auditLogApi.list,
    defaultSort: '-createdAt',
    defaultLimit: 25,
  });

  return (
    <>
      <Input.Search
        placeholder="Search audit logs..."
        value={searchText}
        onChange={(e) => setSearchText(e.target.value)}
        allowClear
      />

      <Table
        dataSource={data}
        loading={loading}
        pagination={{
          current: pagination.current,
          pageSize: pagination.pageSize,
          total,
          showSizeChanger: true,
          pageSizeOptions: ['10', '25', '50', '100'],
        }}
        onChange={handleTableChange}
        columns={[
          {
            title: 'Event', dataIndex: 'eventType', sorter: true,
            filters: Object.entries(facets.category || {}).map(([k, v]) => ({
              text: `${k} (${v})`, value: k,
            })),
          },
          { title: 'Actor', dataIndex: 'actorEmail', sorter: true },
          { title: 'Description', dataIndex: 'description' },
          {
            title: 'Severity', dataIndex: 'severity', sorter: true,
            filters: Object.entries(facets.severity || {}).map(([k, v]) => ({
              text: `${k} (${v})`, value: k,
            })),
          },
          { title: 'Time', dataIndex: 'createdAt', sorter: true, defaultSortOrder: 'descend' },
        ]}
      />
    </>
  );
};
```

---

## 21. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│  SEARCH & FILTERING — THE QUERY INTERFACE LAYER                     │
│                                                                      │
│  Audit Log:                                                          │
│  ├─ Full-text search on search_vector (tsvector)                    │
│  ├─ Faceted counts: category, severity                              │
│  ├─ Cursor pagination (createdAt + id)                              │
│  ├─ 8 filter fields, 90-day date range guard                        │
│  └─ ts_headline for search result highlighting                      │
│                                                                      │
│  Platform Admin:                                                     │
│  ├─ Trigram search on User.email + User.name                        │
│  ├─ Trigram search on Organization.name + slug                      │
│  ├─ Faceted counts: plan, status                                    │
│  ├─ BYPASSRLS for cross-tenant queries                              │
│  └─ Typeahead for user/org search (debounced, cached)               │
│                                                                      │
│  MCP Tools:                                                          │
│  ├─ Full-text search on name + description (tsvector)               │
│  ├─ Filter by status, serviceId                                     │
│  ├─ Faceted count: status                                           │
│  └─ Offset pagination                                               │
│                                                                      │
│  Webhook Outbound:                                                   │
│  ├─ Delivery list: cursor pagination, filter by status/eventType    │
│  ├─ Endpoint list: offset pagination                                │
│  └─ Cost guard: require endpointId, max 30-day range                │
│                                                                      │
│  Billing:                                                            │
│  ├─ Invoice list: offset pagination, filter by status               │
│  ├─ Product catalog: no pagination (small, fixed set)               │
│  └─ Faceted count: invoice status                                   │
│                                                                      │
│  IP Security:                                                        │
│  ├─ Login events: cursor pagination, filter by outcome/userId       │
│  ├─ Blocklist: offset pagination, filter by scope/source            │
│  └─ Cost guard: max 90-day range on login events                    │
│                                                                      │
│  Compliance:                                                         │
│  ├─ DSAR list: filter by status/type, faceted counts                │
│  ├─ Consent records: filter by userId/type                          │
│  └─ Offset pagination                                               │
│                                                                      │
│  Config / Quotas:                                                    │
│  ├─ Feature/quota overrides: no pagination (small per org)          │
│  └─ Simple list (no search needed)                                  │
│                                                                      │
│  API Gateway:                                                        │
│  ├─ PaginatedResponse<T> interface (defined there, implemented here)│
│  ├─ Rate limiting for search endpoints                              │
│  └─ ValidationPipe for query DTOs                                   │
│                                                                      │
│  Database Operations:                                                │
│  ├─ PrismaService: all queries execute through Prisma               │
│  ├─ ReadReplicaPrismaService: analytics/export queries              │
│  ├─ pg_trgm extension: fuzzy search foundation                     │
│  ├─ GIN indexes: search index infrastructure                        │
│  └─ RLS: all queries automatically tenant-scoped                    │
│                                                                      │
│  Redis Operations:                                                   │
│  ├─ CacheService: typeahead result caching                          │
│  └─ Rate limiting: search endpoint throttling                       │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 22. NestJS Module Architecture

```
src/search/
├── search.module.ts                    # @Global: all search services
├── filter-builder.service.ts           # DTO → Prisma WHERE (type-safe, validated)
├── sort-builder.service.ts             # Sort param → Prisma orderBy (whitelist-validated)
├── search.service.ts                   # Full-text (tsvector) + trigram (pg_trgm) query builders
├── cursor.service.ts                   # Cursor encode/decode + keyset WHERE builder
├── facet.service.ts                    # Faceted counts via Prisma groupBy
├── typeahead.service.ts                # Autocomplete with debounce + cache
├── query-cost-guard.service.ts         # Reject unbounded queries (date range, filter requirement)
├── entity-registry.ts                  # All 15 entity configs (filters, sorts, search, pagination)
├── dto/
│   ├── pagination-query.dto.ts         # OffsetPaginationQueryDto, CursorPaginationQueryDto
│   ├── paginated-response.dto.ts       # PaginatedResponse, CursorPaginatedResponse, FacetedPaginatedResponse
│   ├── search-query.dto.ts             # SearchQueryDto (search string validation)
│   └── sort-query.dto.ts              # SortQueryDto (sort field validation)
├── decorators/
│   └── searchable.decorator.ts         # @Searchable() controller method decorator (optional)
└── constants.ts                        # Default limits, max limits, cache TTLs

prisma/migrations/
├── XX_add_fulltext_search_columns/     # tsvector GENERATED columns on audit_logs, mcp_tools
├── XX_add_fulltext_indexes/            # GIN indexes on tsvector columns
└── XX_add_trigram_indexes/             # GIN trigram indexes on names, emails
```

---

## 23. Prometheus Metrics — Search Observability

```
METRICS:

Histograms:
├─ search_query_duration_seconds{entity, search_type}
│  Labels: entity (auditLog, user, mcpTool), search_type (fulltext, trigram, filter_only)
│  Buckets: 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5
│  Source: FilterBuilderService wraps each query
├─ search_facet_duration_seconds{entity}
│  Buckets: 0.005, 0.01, 0.025, 0.05, 0.1

Counters:
├─ search_queries_total{entity, search_type}
├─ search_cost_guard_rejections_total{entity, reason}
│  reason: date_range_exceeded, filter_required
├─ search_typeahead_requests_total{entity, cache_hit}

Gauges:
├─ search_result_count{entity}  — average results per query (gauge)

GRAFANA DASHBOARD (2 rows):

Row 1: Search Performance
├─ Search latency p50/p95/p99 by entity — time series
├─ Queries/min by entity — time series
├─ Cost guard rejections — counter
└─ Cache hit ratio (typeahead) — gauge

Row 2: Search Patterns
├─ Top search terms (logged, not the terms themselves) — table
├─ Result count distribution — histogram
├─ Slow queries (>500ms) — time series
└─ Sort field usage — pie chart

ALERTS:
├─ search_query_duration_seconds p95 > 500ms → WARN
├─ search_query_duration_seconds p99 > 2s → CRITICAL
├─ search_cost_guard_rejections > 100/hour → WARN (UI bug or abuse)
└─ typeahead cache hit ratio < 50% → WARN (cache TTL too short)
```

---

## 24. Security Considerations

```
□ SQL Injection Prevention:
│  ├─ SortBuilder: whitelist validation (rejects unknown sort fields)
│  ├─ FilterBuilder: typed parsing (string→number, string→date, enum validation)
│  ├─ SearchService: sanitizes search input (removes special chars for tsquery)
│  ├─ Prisma: parameterized queries (no string concatenation)
│  ├─ $queryRaw: tagged template literals (auto-parameterized)
│  └─ NEVER use $queryRawUnsafe (blocked by semgrep rule)

□ Information Disclosure:
│  ├─ RLS: all queries scoped by organization_id (tenant isolation)
│  ├─ Platform admin search: requires PlatformAdminGuard role check
│  ├─ Error messages: don't reveal schema details
│  │  ├─ Good: "Invalid sort field. Allowed: createdAt, name"
│  │  └─ Bad: "Column 'foo' does not exist in table 'audit_logs'"
│  ├─ Facet counts: only show categories the user's org has data for
│  └─ Typeahead: scoped to user's org (no cross-tenant suggestions)

□ Denial of Service:
│  ├─ Query cost guard: reject unbounded queries
│  ├─ Search rate limiting: separate from CRUD (30/min for search)
│  ├─ Statement timeout: kills queries exceeding plan tier limit
│  ├─ Max limit: 100 results per page (enforced by class-validator)
│  ├─ Max search length: 200 chars (prevents regex-like explosion)
│  └─ Typeahead min length: 2-3 chars (prevents single-char flood)

□ Data Leakage via Search:
│  ├─ Search results don't include: password hashes, tokens, API key values
│  ├─ ts_headline: HTML-encodes content (no XSS in highlighted snippets)
│  ├─ Cursor tokens: Base64-encoded { id, createdAt } (no sensitive data)
│  └─ Audit log search: actor_email visible only within same org (RLS)
```

---

## 25. Performance Optimization Patterns

```
PATTERN 1: PARALLEL COUNT + DATA

// Instead of sequential:
const data = await prisma.auditLog.findMany({ where, orderBy, skip, take });
const total = await prisma.auditLog.count({ where }); // Waits for data query first

// Use parallel:
const [data, total] = await Promise.all([
  prisma.auditLog.findMany({ where, orderBy, skip, take }),
  prisma.auditLog.count({ where }),
]);
// ~2x faster (queries run concurrently)


PATTERN 2: SKIP COUNT FOR CURSOR PAGINATION

// Cursor pagination: don't need total count
// hasMore = fetched limit + 1 rows (one extra to check)
const data = await prisma.auditLog.findMany({
  where: { ...where, ...cursorWhere },
  orderBy,
  take: limit + 1,
});
const hasMore = data.length > limit;
const result = hasMore ? data.slice(0, limit) : data;
// No COUNT query → 50% fewer queries


PATTERN 3: SELECT ONLY NEEDED FIELDS

// Instead of: SELECT * FROM audit_logs (all columns including JSONB)
const data = await prisma.auditLog.findMany({
  where,
  select: {
    id: true,
    eventType: true,
    category: true,
    severity: true,
    actorEmail: true,
    description: true,
    createdAt: true,
    // Exclude: metadata (large JSONB), changes (large JSONB)
  },
});
// Smaller result set → less memory, faster serialization


PATTERN 4: COVERING INDEX FOR COMMON QUERIES

-- Most common audit log query: list by org + time
-- Index covers: WHERE org_id = X ORDER BY created_at DESC
-- If SELECT fields are in the index, PostgreSQL uses index-only scan (no heap access)

-- Already planned:
CREATE INDEX idx_audit_logs_org_created ON audit_logs (organization_id, created_at DESC);
-- This is a covering index for: SELECT id, event_type, created_at FROM audit_logs WHERE org_id = X


PATTERN 5: MATERIALIZED VIEW FOR PLATFORM STATS

-- For platform admin overview (org count by plan, user count, etc.)
-- These are aggregate queries across ALL data (expensive without cache)
-- Option A: Redis cache (5min TTL) — simpler, already have Redis
-- Option B: Materialized view — heavier, but SQL-pure
-- DECISION: Redis cache (Option A) for MVP

// In PlatformStatsService:
async getOverviewStats() {
  return this.cache.getOrSet('platform:stats:overview', 300, async () => {
    const [orgsByPlan, totalUsers, totalTools] = await Promise.all([
      this.prisma.organization.groupBy({ by: ['plan'], _count: true }),
      this.prisma.user.count({ where: { deletedAt: null } }),
      this.prisma.mcpTool.count({ where: { deletedAt: null } }),
    ]);
    return { orgsByPlan, totalUsers, totalTools };
  });
}
```

---

## 26. Migration — Adding tsvector Columns & Indexes

```sql
-- Migration: XX_add_search_infrastructure.sql

-- 1. Full-text search columns (GENERATED STORED)
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(event_type, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(actor_email, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(resource_type, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'C')
  ) STORED;

ALTER TABLE mcp_tools ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B')
  ) STORED;

-- 2. Full-text search indexes (GIN)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_audit_logs_search
  ON audit_logs USING GIN (search_vector);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_mcp_tools_search
  ON mcp_tools USING GIN (search_vector);

-- 3. Trigram indexes (GIN with gin_trgm_ops)
-- pg_trgm extension already installed (database-operations-plan)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users_email_trgm
  ON users USING GIN (email gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_organizations_name_trgm
  ON organizations USING GIN (name gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_backend_services_name_trgm
  ON backend_services USING GIN (name gin_trgm_ops);

-- Note: idx_users_name_trgm already planned in database-operations-plan
```

```
MIGRATION NOTES:

GENERATED STORED columns:
├─ PostgreSQL 12+ feature
├─ Column value auto-computed from source columns on INSERT/UPDATE
├─ No trigger needed
├─ Cannot be written to directly (INSERT INTO ... search_vector = ... → error)
├─ Prisma: exclude from @map/@default, include @@ignore in Prisma schema
│  └─ Or use raw SQL for search queries (which we do)
├─ Storage: adds ~50-200 bytes per row (depends on text length)
└─ Rebuild: ALTER TABLE ... ALTER COLUMN search_vector SET GENERATED ... (re-populates)

CONCURRENTLY:
├─ CREATE INDEX CONCURRENTLY doesn't lock the table during build
├─ Takes longer but doesn't block writes
├─ Must be run outside a transaction (Prisma: use raw SQL migration)
├─ If interrupted: leaves invalid index (DROP and retry)
└─ Critical for: production deployment with live traffic

PRISMA SCHEMA CONSIDERATION:
├─ tsvector is not a native Prisma type
├─ Option A: @db.Unsupported("tsvector") — Prisma sees but can't query
├─ Option B: @@ignore the column — Prisma doesn't see it at all
├─ DECISION: @@ignore + raw SQL for search queries
├─ Reason: all full-text queries use $queryRaw anyway (ts_rank, ts_headline)
└─ Prisma generates client without search_vector field (no confusion)
```

---

## 27. Testing Strategy

```
UNIT TESTS (~30 tests):

FilterBuilderService:
├─ Builds equals filter from string param
├─ Builds in filter from comma-separated param
├─ Builds contains filter (case-insensitive)
├─ Builds date range filter (gte/lte)
├─ Parses number correctly (rejects NaN)
├─ Parses boolean correctly (true/false only)
├─ Validates enum against allowed values (rejects invalid)
├─ Skips undefined/empty params
├─ Handles multiple filters simultaneously

SortBuilderService:
├─ Parses "createdAt" → { createdAt: 'asc' }
├─ Parses "-createdAt" → { createdAt: 'desc' }
├─ Returns default sort when no param
├─ Throws BadRequestException for invalid sort field (SQL injection prevention)
├─ Lists allowed fields in error message

SearchService:
├─ buildFullTextQuery: sanitizes special characters
├─ buildFullTextQuery: converts "login failed" to "login:* & failed:*"
├─ buildTrigramQuery: builds Prisma contains with mode insensitive
├─ buildMultiFieldTrigramQuery: builds OR across multiple fields

CursorService:
├─ encode: produces valid Base64url string
├─ decode: parses encoded cursor back to payload
├─ decode: returns null for invalid cursor
├─ buildCursorWhere: creates correct OR condition for keyset pagination

QueryCostGuardService:
├─ Allows query within max date range
├─ Rejects query exceeding max date range
├─ Rejects query with from > to
├─ Rejects query with no filters when requireAtLeastOneFilter
├─ Allows query for entity without cost config

PaginatedResponse:
├─ Sets hasMore=true when offset + data.length < total
├─ Sets hasMore=false when at end

CursorPaginatedResponse:
├─ Sets hasMore=true when data.length > limit (slices to limit)
├─ Sets hasMore=false when data.length <= limit
├─ Sets nextCursor from last item

TypeaheadService:
├─ Returns empty for query below minLength
├─ Returns empty for unknown entity
├─ Returns results from cache on hit
├─ Queries database on cache miss

INTEGRATION TESTS (~15 tests):

Full-text search:
├─ Search audit logs with tsvector: returns ranked results
├─ Search MCP tools with tsvector: returns results with highlight
├─ Full-text handles special characters gracefully
├─ Full-text returns 0 results for non-matching query

Trigram search:
├─ ILIKE search on User.name returns matches
├─ ILIKE search on Organization.name returns matches
├─ Case-insensitive search works

Cursor pagination:
├─ First page: returns data + nextCursor
├─ Second page with cursor: returns correct next page
├─ Last page: hasMore=false, nextCursor=null
├─ Cursor pagination produces no duplicates across pages

Faceted counts:
├─ Returns correct counts per category
├─ Facet counts match data when filtered

Query cost guard:
├─ Rejects 100-day audit log query (max 90 days)
├─ Accepts 30-day audit log query

End-to-end:
├─ GET /api/v1/audit-logs?search=login&category=AUTH&sort=-createdAt&limit=10
│  → returns PaginatedResponse with facets, highlights, correct total
├─ Typeahead: GET /api/v1/search/typeahead/users?q=bas → returns matching users
```

---

## 28. When to Add Elasticsearch

```
CURRENT: POSTGRESQL-NATIVE SEARCH IS SUFFICIENT

Scale thresholds where PostgreSQL search starts to struggle:
├─ > 10M rows in a single searchable table
├─ > 50 concurrent search queries per second
├─ Full-text search across 10+ fields with complex ranking
├─ Real-time analytics aggregations (not just faceted counts)
├─ Multi-language search with per-language stemming
├─ Geospatial search (nearest neighbor, polygon)
└─ Autocomplete with typo correction across millions of records

Our current scale:
├─ Largest table: audit_logs (~50K rows/day × 90 days = ~4.5M rows)
├─ Search concurrency: <10 concurrent searches (small user base initially)
├─ Full-text fields: 2 entities (audit_logs, mcp_tools)
├─ Language: English only
├─ No geospatial requirements
└─ VERDICT: PostgreSQL is sufficient for 12-18 months minimum

WHEN TO ADD ELASTICSEARCH:

Trigger 1: audit_logs exceeds 10M rows AND search latency p95 > 500ms
Trigger 2: need cross-entity search (search across audit + tools + users in one query)
Trigger 3: need typo-tolerant autocomplete across all entities
Trigger 4: need analytics aggregations (time-series histograms, cardinality)

MIGRATION PATH:

Phase 1 (current): PostgreSQL-native (tsvector, pg_trgm)
Phase 2 (trigger): Add Elasticsearch for audit_logs only
  ├─ Sync: CDC (Change Data Capture) via Debezium → Kafka → Elasticsearch
  ├─ OR: Application-level sync (after Prisma write → ES index)
  ├─ Fallback: if ES is down, fall back to PostgreSQL search
  └─ Dual-write initially, then cut over

Phase 3 (scale): Add more entities to Elasticsearch
  ├─ MCP tools, users, organizations
  ├─ Unified search endpoint: /api/v1/search?q=term → results from all entities
  └─ Per-entity search still available for filtered views

COST ESTIMATE:
├─ Managed ES (AWS OpenSearch): ~$150/mo for smallest production cluster
├─ Self-hosted: ~$100/mo (2 nodes × t3.medium)
├─ Operational: index management, mapping updates, cluster health
└─ NOT justified at current scale — PostgreSQL is free and sufficient
```

---

## 29. Execution Order

### Phase P1 — Core DTOs & Builders (Week 1)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P1.1 | PaginationQueryDto: offset + cursor DTOs with class-validator | 1.5h | — |
| P1.2 | PaginatedResponse + CursorPaginatedResponse + FacetedPaginatedResponse | 1.5h | — |
| P1.3 | FilterBuilderService: DTO → Prisma WHERE with type parsing + enum validation | 3h | — |
| P1.4 | SortBuilderService: sort param → Prisma orderBy with whitelist validation | 1.5h | — |
| P1.5 | CursorService: encode/decode + keyset WHERE builder | 1.5h | — |
| P1.6 | QueryCostGuardService: date range validation + filter requirement checks | 1.5h | — |
| P1.7 | SearchModule: @Global with all providers | 0.5h | P1.1-P1.6 |
| P1.8 | Entity registry: all 15 entity configs (filter, sort, search, pagination) | 3h | P1.3-P1.5 |
| P1.9 | Unit tests: all builders, DTOs, cursor, cost guard | 3h | P1.1-P1.8 |

### Phase P2 — Search Infrastructure (Week 1-2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P2.1 | Migration: tsvector GENERATED columns on audit_logs, mcp_tools | 1h | — |
| P2.2 | Migration: GIN indexes on tsvector columns (CONCURRENTLY) | 0.5h | P2.1 |
| P2.3 | Migration: GIN trigram indexes on users.email, organizations.name, backend_services.name | 0.5h | — |
| P2.4 | SearchService: full-text query builder (tsquery, ts_rank, ts_headline) | 3h | P2.1 |
| P2.5 | SearchService: trigram query builder (ILIKE with mode insensitive) | 1h | P2.3 |
| P2.6 | FacetService: groupBy-based faceted counts | 1.5h | P1.3 |
| P2.7 | TypeaheadService: autocomplete with Redis cache | 2h | P2.5 |
| P2.8 | Integration tests: full-text search, trigram search, facets, typeahead | 3h | P2.4-P2.7 |

### Phase P3 — Endpoint Integration (Week 2)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P3.1 | Audit log list endpoint: migrate to shared DTOs + FilterBuilder + cursor pagination | 2h | All |
| P3.2 | Platform admin org/user search: migrate to shared DTOs + trigram + facets | 2h | All |
| P3.3 | MCP tool list endpoint: add full-text search + filters + pagination | 2h | All |
| P3.4 | Webhook delivery list: migrate to cursor pagination + filters | 1.5h | All |
| P3.5 | Login event list: cursor pagination + outcome filter + facets | 1.5h | All |
| P3.6 | Invoice, DSAR, consent, blocklist: migrate to shared DTOs | 2h | All |
| P3.7 | Typeahead endpoints: /search/typeahead/{entity}?q=... | 1h | P2.7 |
| P3.8 | Search rate limiting: separate rate limit tier for search endpoints | 1h | — |

### Phase P4 — Frontend & Observability (Week 2-3)

| # | Task | Effort | Dependencies |
|---|------|--------|-------------|
| P4.1 | useSearchableTable hook: Ant Design Table integration (search, filter, sort, paginate) | 3h | P3.1-P3.6 |
| P4.2 | Audit log table component: full search + faceted filters + cursor pagination | 2h | P4.1 |
| P4.3 | Platform admin tables: org/user search with typeahead | 1.5h | P4.1 |
| P4.4 | Prometheus metrics: search duration, query count, cost guard rejections, cache hit ratio | 1.5h | P3.1-P3.6 |
| P4.5 | Grafana dashboard: 2-row search performance dashboard | 1.5h | P4.4 |
| P4.6 | End-to-end tests: HTTP → search → response with correct shape, facets, highlighting | 2h | All |

### Total Estimated Effort: ~52 hours (~6.5 working days)

---

## Libraries & Dependencies

| Package | Version | Purpose | Already Installed? |
|---------|---------|---------|:------------------:|
| `class-validator` | `^0.14.x` | DTO validation (query params) | ✅ (NestJS standard) |
| `class-transformer` | `^0.5.x` | DTO transformation (string→number) | ✅ (NestJS standard) |
| `@prisma/client` | `^6.x` | ORM queries | ✅ (Database Ops) |
| `prom-client` | `^15.x` | Prometheus metrics | ✅ (Observability) |
| `ioredis` | `^5.4.x` | Typeahead cache | ✅ (Redis Ops) |

New npm dependencies: **0** — this module is built entirely on PostgreSQL features (tsvector, pg_trgm, GIN indexes) and existing NestJS/Prisma infrastructure. No external search library required.

PostgreSQL features used: `tsvector`, `tsquery`, `ts_rank`, `ts_headline`, `to_tsvector`, `setweight`, `pg_trgm` extension, GIN indexes with `gin_trgm_ops`.

---

> **This module is the query interface layer.** Every time a user opens a list page, searches for a record, filters a table, or pages through results, this module's DTOs, builders, and services process the request. Without it, each endpoint reinvents pagination, filtering, sorting, and search — with inconsistent query params, no sort validation, and no query cost protection.

> **0 new dependencies.** PostgreSQL 16's built-in search capabilities — tsvector for full-text with ranking and highlighting, pg_trgm for fuzzy substring matching — are sufficient for our scale. The shared infrastructure is TypeScript services built on Prisma and class-validator, not external libraries.

> **FilterBuilder + SortBuilder = the security fix.** Today, sort fields pass unchecked into queries. SortBuilder's whitelist validation stops SQL injection at the query parameter layer. FilterBuilder's typed parsing ensures dates are dates, enums are valid, and UUIDs are UUIDs — before they reach Prisma.

> **Cursor pagination is the performance unlock.** Audit logs, login events, and webhook deliveries grow unboundedly. Offset pagination slows linearly with depth (OFFSET 100000 = skip 100K rows). Cursor pagination is constant-time at any depth — the index handles the comparison directly.

> **5 new GIN indexes, 2 new tsvector columns.** The migration adds search infrastructure to PostgreSQL without requiring an external search engine. GIN indexes are the inverse index structure that makes both full-text and trigram searches fast — sub-10ms on tables with millions of rows.
