# File Storage & Asset Management — The Binary Data Layer

## Execution amendment — 2026-10-26

- **Plan ID / stage:** FILE / G; implementation remains pending unless the baseline below says partial.
- **Required completed gates:** TENANT, RBAC, JOBS, QUOTA. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own tenant-scoped object keys, asset metadata, upload verification and cleanup.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** Signed URL scope binds tenant/object/expiry; require quarantine and content verification before serving uploads; deletion must reach storage, versions and caches.
- **Acceptance gate:** Cross-tenant URL manipulation fails; oversize/malicious upload remains quarantined; repeated cleanup is idempotent.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Plan — not yet implemented  
> **Last updated**: 2026-10-26
> **Scope**: The centralized file storage infrastructure that ALL modules use to upload, process, store, retrieve, and expire binary assets. Covers: `StorageModule` (driver-based abstraction: local filesystem for dev, AWS S3 for production), `StorageService` (upload, download, delete, presigned URL generation), `FileMetadataService` (Prisma model tracking every stored file: owner, tenant, size, MIME type, purpose, expiry), upload pipeline (`multer` memory storage → MIME validation → virus scan via ClamAV → image processing via `sharp` → storage driver → metadata record), download pipeline (presigned S3 URLs for production, express.static for dev), image processing pipeline (avatar resize/crop/WebP conversion, logo resize with transparency, thumbnail generation), S3 bucket architecture (3 buckets: `assets` for permanent files, `exports` for temporary downloads, `backups` for database/Redis snapshots), CDN integration (CloudFront for asset delivery with cache invalidation), tenant-scoped file isolation (S3 key prefix `tenants/{orgId}/`), file quota enforcement per tenant plan tier, temporary file expiry (BullMQ cleanup job), virus/malware scanning (ClamAV via `clamscan`), and frontend upload components (Ant Design Upload with progress, drag-and-drop, preview). This module provides the storage abstraction that 8+ modules reference but none implement.  
> **NOT to be confused with**: Individual module upload UIs (what each upload is for). Those modules define WHAT to upload and WHY. This module defines HOW — the infrastructure, processing, storage, delivery, and lifecycle layer beneath all file operations.  
> **Depends on**: TENANT, RBAC, JOBS, QUOTA; authoritative gates are listed above and in [modules.md](modules.md).
> **Consumed by**: Settings & Profile (user avatars), Tenant Provisioning (org logos), Compliance & Data Privacy (DSAR export files, DPA PDFs), Data Isolation (per-tenant data exports), Database Operations (backup files), Onboarding (org logo step), Platform Admin (user/org avatars in admin views), Security Hardening (SSRF validation for upload URLs)  
> **Tech stack**: AWS S3 (via `@aws-sdk/client-s3@^3.x` + `@aws-sdk/s3-request-presigner@^3.x`) · multer@^1.4.x · sharp@^0.33.x · clamscan@^2.2.x · CloudFront (CDN) · Prisma 6 · BullMQ (cleanup jobs)

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — The File Lifecycle](#2-architecture-overview--the-file-lifecycle)
3. [Design Decisions — S3 + Driver Pattern](#3-design-decisions--s3--driver-pattern)
4. [StorageModule — The Global File Layer](#4-storagemodule--the-global-file-layer)
5. [Storage Driver Interface — Local vs S3](#5-storage-driver-interface--local-vs-s3)
6. [S3 Bucket Architecture — Three Buckets](#6-s3-bucket-architecture--three-buckets)
7. [FileMetadata Prisma Model](#7-filemetadata-prisma-model)
8. [Upload Pipeline — From HTTP to Storage](#8-upload-pipeline--from-http-to-storage)
9. [Multer Configuration — Memory Storage & Limits](#9-multer-configuration--memory-storage--limits)
10. [MIME Type Validation — Content-Based Detection](#10-mime-type-validation--content-based-detection)
11. [Virus Scanning — ClamAV Integration](#11-virus-scanning--clamav-integration)
12. [Image Processing — sharp Pipeline](#12-image-processing--sharp-pipeline)
13. [Avatar Upload — End-to-End Flow](#13-avatar-upload--end-to-end-flow)
14. [Organization Logo Upload — End-to-End Flow](#14-organization-logo-upload--end-to-end-flow)
15. [Export File Storage — DSAR & Data Exports](#15-export-file-storage--dsar--data-exports)
16. [Backup File Storage — Database & Redis](#16-backup-file-storage--database--redis)
17. [Download Pipeline — Presigned URLs & Streaming](#17-download-pipeline--presigned-urls--streaming)
18. [CDN Integration — CloudFront for Assets](#18-cdn-integration--cloudfront-for-assets)
19. [Tenant-Scoped File Isolation](#19-tenant-scoped-file-isolation)
20. [File Quota Enforcement](#20-file-quota-enforcement)
21. [Temporary File Expiry & Cleanup](#21-temporary-file-expiry--cleanup)
22. [Frontend Upload Components](#22-frontend-upload-components)
23. [How This Module Connects to All Others](#23-how-this-module-connects-to-all-others)
24. [NestJS Module Architecture](#24-nestjs-module-architecture)
25. [API Endpoints](#25-api-endpoints)
26. [Prometheus Metrics — Storage Observability](#26-prometheus-metrics--storage-observability)
27. [Security Considerations](#27-security-considerations)
28. [Testing Strategy](#28-testing-strategy)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW — 8+ MODULES NEED FILE STORAGE, AND EVERY ONE REINVENTS IT:

SETTINGS/PROFILE PLAN says:   "multer memory storage → sharp → local filesystem"  — hardcoded local upload, no S3
                              "FUTURE: S3/CloudFront" at line 695                  — acknowledged but never built
                              "UPLOAD_DRIVER env var: 'local' | 's3'" at line 699  — driver concept named, not implemented

DATA ISOLATION PLAN says:     "await this.s3.putObject({ Bucket: EXPORT_BUCKET })" — raw S3 call, no abstraction
                              "this.s3.getSignedUrl('getObject', ...)"             — presigned URL inline

COMPLIANCE PLAN says:         "Delivered: signed S3 URL (24-hour expiry)"          — S3 URL generation per-module
                              "DSAR results encrypted at rest (S3 SSE)"            — encryption config per-module
                              "DPA: PDF download"                                  — file serving, no shared service

DATABASE OPERATIONS says:     "pg_basebackup: weekly full backup to S3"            — S3 as backup destination
                              "WAL archiving: continuous to S3"                    — separate S3 usage
                              "encrypted with gpg before S3 upload"                — encryption per-module
                              "Output: signed S3 URL (24-hour expiry)"             — per-tenant export

REDIS OPERATIONS says:        "RDB snapshots: copy to S3 every hour"               — yet another S3 client

ONBOARDING PLAN says:         "org.logoUrl is set → step auto-completed"           — logo upload assumed
TENANT PROVISIONING says:     "logoUrl: string | null"                             — field exists, upload undefined
API GATEWAY PLAN says:        "File upload: 120s timeout"                          — timeout set, upload handler missing
                              "imgSrc: ['self', 'data:', 'https:']"               — CSP allows external avatars

SECURITY HARDENING says:      "SSRF protection: URL validation for outbound"       — file URLs need validation
                              "Data export: S3 URL generation (internal)"          — marked as SSRF-safe

BACKGROUND JOBS says:         "data-export queue" + "geoip-download queue"         — jobs that produce/consume files
```

### What Happens Without This Module

```
WITHOUT CENTRALIZED FILE STORAGE:
├─ 5+ modules each create their own S3 client → 5 credential configs to manage
├─ Settings uses local filesystem in dev AND production (no CDN, no HA)
├─ Compliance creates raw S3 putObject calls → no shared presigned URL logic
├─ Database backups upload to S3 without shared encryption/key management
├─ No virus scanning on any upload → uploaded files can contain malware
├─ No file metadata tracking → can't answer "what files does this tenant have?"
├─ No tenant-scoped isolation → key prefix convention inconsistent across modules
├─ No quota enforcement → one tenant uploads 100 GB, no one notices
├─ No cleanup of expired export files → S3 costs grow silently
├─ Avatar/logo uploads work only on the pod that received the request (local FS)
│  └─ Multi-pod deployment: pod A saves avatar, pod B serves 404
├─ No CDN → every avatar/logo request hits the API server
└─ Each module reimplements MIME validation, size limits, error handling

WITH CENTRALIZED FILE STORAGE:
├─ ONE StorageService with driver interface → swap local ↔ S3 via env var
├─ ONE S3 client → single credential config, connection pooling, retry policy
├─ Shared presigned URL generation with configurable expiry
├─ Virus scanning on every upload before storage
├─ FileMetadata Prisma model → queryable record of every file in the system
├─ Tenant-scoped S3 key prefix → enforced by StorageService, not per-module
├─ Quota enforcement via tenant plan tier → checked before upload
├─ BullMQ cleanup job → expired files deleted automatically
├─ CloudFront CDN for permanent assets → avatars/logos served from edge
└─ Every module calls storageService.upload() — same validation, same security
```

### The Gap Count

```
MODULES THAT NEED THIS:                 WHAT THEY NEED:
├─ Settings & Profile                   Avatar upload (JPEG/PNG/WebP → S3 → CDN)
├─ Tenant Provisioning / Onboarding     Logo upload (JPEG/PNG/SVG → S3 → CDN)
├─ Compliance & Data Privacy            DSAR export storage (JSON → S3 → presigned URL, 7-day expiry)
├─ Data Isolation                       Per-tenant data export (JSON → S3 → presigned URL, 24h expiry)
├─ Database Operations                  DB backup storage (pg_dump → gpg → S3, 35-day retention)
├─ Redis Operations                     RDB snapshot storage (dump.rdb → S3, 7-day retention)
├─ Audit Log                            CSV/JSON export (streamed → S3 → presigned URL, 24h expiry)
├─ Platform Admin                       Bulk export files, tenant data packages
└─ Background Jobs                      GeoIP database download (MaxMind → local cache)

TOTAL: 9 modules consume file storage
TOTAL FILES TYPES: avatars, logos, data exports, DB backups, Redis snapshots, audit exports, GeoIP DBs
TOTAL S3 OPERATIONS: upload, download, presigned URL, delete, list, copy
```

---

## 2. Architecture Overview — The File Lifecycle

```
┌─────────────────────────────────────────────────────────────────────────┐
│                        FILE LIFECYCLE                                    │
│                                                                         │
│  ┌─────────┐    ┌──────────┐    ┌──────────┐    ┌────────┐    ┌──────┐ │
│  │ UPLOAD  │───►│ VALIDATE │───►│ PROCESS  │───►│ STORE  │───►│ SERVE││
│  │ (HTTP)  │    │ (Guard)  │    │ (sharp)  │    │ (S3)   │    │(CDN) ││
│  └─────────┘    └──────────┘    └──────────┘    └────────┘    └──────┘ │
│       │              │               │               │             │    │
│  multer         MIME check      resize/crop     S3 putObject   CloudFront│
│  memory         file-type       WebP convert    key prefix     presigned │
│  buffer         size limit      strip EXIF      encrypt SSE    URL cache │
│                 virus scan      thumbnail       metadata DB              │
│                                                                         │
│  ┌─────────────────────────────────────────────────────────────────────┐│
│  │                     FILE METADATA (PostgreSQL)                      ││
│  │  id · tenantId · uploadedBy · bucket · key · filename · mimeType   ││
│  │  size · purpose · expiresAt · createdAt · deletedAt                ││
│  └─────────────────────────────────────────────────────────────────────┘│
│                                                                         │
│  ┌─────────────────────────────────────────────────────────────────────┐│
│  │                     CLEANUP (BullMQ)                                ││
│  │  file-cleanup queue: delete expired files (exports, temp)           ││
│  │  Cron: every hour, scan FileMetadata where expiresAt < NOW()       ││
│  │  Delete from S3 + soft-delete metadata record                      ││
│  └─────────────────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────────────────┘
```

### Request Flow — Avatar Upload Example

```
CLIENT                    API SERVER                          S3 / CDN
──────                    ──────────                          ────────
POST /api/v1/me/avatar
Content-Type: multipart/form-data
[5 MB JPEG file]
       │
       ▼
  ┌──────────────────────────────────────────────────────────────────┐
  │ 1. multer (memory storage)                                       │
  │    ├─ Intercepts multipart/form-data                             │
  │    ├─ Stores file in memory buffer (max 5 MB for avatars)        │
  │    └─ Attaches Express.Multer.File to request                    │
  │                                                                  │
  │ 2. FileValidationPipe                                            │
  │    ├─ Checks file exists (not null)                              │
  │    ├─ Checks file.size ≤ MAX_SIZE (5 MB)                        │
  │    ├─ Reads magic bytes via file-type library                    │
  │    │   └─ Validates actual content, NOT just extension           │
  │    ├─ Checks MIME in allowlist [image/jpeg, image/png, ...]      │
  │    └─ Rejects: BadRequestException if any check fails            │
  │                                                                  │
  │ 3. VirusScanService.scan(buffer)  [if CLAM_AV_ENABLED=true]     │
  │    ├─ Sends buffer to ClamAV daemon via TCP socket               │
  │    ├─ ClamAV scans for known malware signatures                  │
  │    └─ Rejects: BadRequestException('Malware detected')           │
  │                                                                  │
  │ 4. ImageProcessingService.processAvatar(buffer)                  │
  │    ├─ sharp(buffer)                                              │
  │    │   .resize(256, 256, { fit: 'cover', position: 'centre' })   │
  │    │   .webp({ quality: 80 })                                    │
  │    │   .toBuffer()                                               │
  │    ├─ Output: ~20-60 KB WebP buffer                              │
  │    └─ EXIF metadata automatically stripped                       │
  │                                                                  │
  │ 5. StorageService.upload({                                       │
  │      bucket: 'assets',                                           │
  │      key: 'tenants/{orgId}/avatars/{userId}-{rand8}.webp',       │
  │      buffer: processedBuffer,                                    │
  │      contentType: 'image/webp',                                  │
  │      metadata: { purpose: 'avatar', uploadedBy: userId },        │
  │    })                                                            │
  │    ├─ S3 PutObject with SSE-S3 encryption ─────────────────────► │ S3: store object
  │    ├─ Create FileMetadata record in PostgreSQL                   │
  │    ├─ Delete old avatar file if exists                           │
  │    └─ Invalidate CDN cache for old avatar path                   │
  │                                                                  │
  │ 6. Return { avatarUrl: 'https://cdn.example.com/tenants/...' }   │
  └──────────────────────────────────────────────────────────────────┘
       │
       ▼
  200 OK { avatarUrl: "https://cdn.example.com/..." }
```

### Storage Topology

```
┌──────────────────────────────────────────────────────────────────────┐
│                        S3 BUCKET ARCHITECTURE                         │
│                                                                      │
│  BUCKET 1: mcp-{env}-assets (PERMANENT)                             │
│  ├─ Purpose: Avatars, logos, branding assets                         │
│  ├─ Lifecycle: No auto-expiry (deleted when user/org deleted)        │
│  ├─ Encryption: SSE-S3 (AES-256)                                    │
│  ├─ CDN: CloudFront distribution (cache 30 days, immutable keys)    │
│  ├─ Access: Public read via CDN (no presigned URLs needed)           │
│  ├─ Versioning: Disabled (new uploads use new key with random suffix)│
│  └─ Key structure:                                                   │
│     tenants/{orgId}/avatars/{userId}-{rand8}.webp                   │
│     tenants/{orgId}/logos/{orgId}-{rand8}.webp                      │
│     tenants/{orgId}/logos/{orgId}-{rand8}.svg                       │
│                                                                      │
│  BUCKET 2: mcp-{env}-exports (TEMPORARY)                            │
│  ├─ Purpose: Data exports, DSAR results, audit log exports          │
│  ├─ Lifecycle: S3 lifecycle rule → delete after 30 days              │
│  ├─ Encryption: SSE-S3 (AES-256)                                    │
│  ├─ CDN: NONE (private, presigned URLs only)                        │
│  ├─ Access: Presigned GET URLs (1-24 hour expiry)                   │
│  ├─ Versioning: Disabled                                             │
│  └─ Key structure:                                                   │
│     tenants/{orgId}/exports/data/{timestamp}-{rand8}.json            │
│     tenants/{orgId}/exports/dsar/{dsarId}/{timestamp}.json           │
│     tenants/{orgId}/exports/audit/{date}-{rand8}.csv                │
│     tenants/{orgId}/exports/audit/{date}-{rand8}.json               │
│                                                                      │
│  BUCKET 3: mcp-{env}-backups (OPERATIONAL)                          │
│  ├─ Purpose: Database backups, Redis snapshots                       │
│  ├─ Lifecycle: S3 lifecycle → IA after 7d, Glacier after 35d        │
│  ├─ Encryption: SSE-KMS (AWS KMS managed key)                       │
│  ├─ CDN: NONE (private, never served to users)                      │
│  ├─ Access: IAM role only (no presigned URLs)                       │
│  ├─ Versioning: Enabled (for PITR recovery)                         │
│  └─ Key structure:                                                   │
│     database/daily/{date}/mcp-full.sql.gpg                          │
│     database/wal/{segment}.gz                                        │
│     redis/hourly/{timestamp}/dump.rdb                               │
│     redis/aof/{timestamp}/appendonly.aof                            │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — S3 + Driver Pattern

### Decision 1: AWS S3 vs Alternatives

```
OPTION A: AWS S3 (CHOSEN)
├─ Pros:
│  ├─ Industry standard, 99.999999999% (11 nines) durability
│  ├─ Native presigned URLs with configurable expiry
│  ├─ S3 lifecycle rules for automatic expiry (exports bucket)
│  ├─ S3 storage classes (Standard → IA → Glacier) for backups
│  ├─ SSE-S3 and SSE-KMS encryption at rest
│  ├─ CloudFront integration for CDN delivery
│  ├─ IAM policies for fine-grained access control
│  ├─ Event notifications (S3 → SQS/SNS) for downstream processing
│  ├─ Cross-region replication for DR
│  └─ @aws-sdk/client-s3 v3: modular, tree-shakeable, TypeScript-native
├─ Cons:
│  ├─ AWS vendor lock-in
│  └─ Egress costs ($0.09/GB)
├─ Cost estimate (100 tenants, 10 GB assets, 50 GB exports, 500 GB backups):
│  ├─ Storage: ~$15/month (S3 Standard + IA + Glacier mix)
│  ├─ Requests: ~$5/month (PUTs + GETs)
│  ├─ Egress: ~$10/month (CDN reduces direct S3 egress)
│  └─ Total: ~$30/month
└─ Decision: CHOSEN — best durability, lifecycle management, CDN integration

OPTION B: Cloudflare R2
├─ Pros: Zero egress fees, S3-compatible API
├─ Cons: Smaller feature set, no storage classes, no KMS
└─ Decision: REJECTED — missing lifecycle transitions for backup tier

OPTION C: MinIO (self-hosted)
├─ Pros: S3-compatible, no cloud dependency, open source
├─ Cons: Operational overhead, no managed lifecycle, DIY durability
└─ Decision: REJECTED — not worth managing storage infrastructure

OPTION D: Local filesystem + NFS
├─ Pros: Simple, no cloud dependency
├─ Cons: No durability guarantees, no CDN, doesn't scale across pods
└─ Decision: USED FOR DEV ONLY — driver pattern makes this the local driver
```

### Decision 2: Driver Pattern vs Direct S3

```
WHY A DRIVER PATTERN:
├─ Local development: developers don't need AWS credentials
│  └─ ./uploads/ directory + express.static serves files locally
├─ Test environment: in-memory driver for unit tests (no I/O)
├─ Production: S3 driver with full feature set
├─ Swap via single env var: STORAGE_DRIVER=local|s3|memory
│
│  StorageDriver interface ─────► LocalStorageDriver (dev)
│                           ├───► S3StorageDriver (prod)
│                           └───► MemoryStorageDriver (test)
│
│  Every module calls: storageService.upload(), storageService.getUrl()
│  No module knows or cares which driver is active
│
EXISTING REFERENCE:
├─ Settings/Profile plan (line 699): "UPLOAD_DRIVER env var: 'local' | 's3'"
│  └─ This module implements what Settings/Profile already named
└─ The driver interface was anticipated — this module delivers it
```

### Decision 3: Presigned URLs vs Proxy Streaming

```
FOR DOWNLOADS:
├─ PERMANENT ASSETS (avatars, logos): CloudFront public URL
│  ├─ No presigned URL needed — files are publicly readable
│  ├─ CDN caches at edge → 5ms latency globally
│  └─ URL format: https://cdn.example.com/tenants/{orgId}/avatars/...
│
├─ TEMPORARY EXPORTS (DSAR, data exports, audit CSVs): Presigned S3 GET URL
│  ├─ URL contains signature + expiry in query params
│  ├─ Configurable expiry: 1 hour (audit CSV) to 7 days (DSAR)
│  ├─ No proxy needed — client downloads directly from S3
│  ├─ Reduces API server load (large exports bypass the app)
│  └─ URL format: https://mcp-prod-exports.s3.amazonaws.com/...?X-Amz-Signature=...
│
├─ BACKUPS: Never served to users
│  ├─ Accessed only by infrastructure (restore scripts, DR)
│  └─ IAM role on the pod, no presigned URLs

WHY NOT PROXY STREAMING:
├─ Proxy means every byte flows through the API server
│  ├─ 50 MB export × 10 concurrent downloads = 500 MB through API pod
│  ├─ Blocks event loop, increases memory, competes with API traffic
│  └─ Defeats the purpose of having a CDN or S3
├─ Presigned URLs: API generates a URL (1ms), client downloads from S3/CDN
│  ├─ API server stays free for API requests
│  └─ S3 handles the data transfer (infinite bandwidth)
└─ Exception: Virus-scanned re-downloads in dev (local driver proxies)
```

### Decision 4: ClamAV vs No Virus Scanning

```
WHY SCAN UPLOADS:
├─ User-uploaded files (avatars, logos) could contain malware
├─ An avatar that's actually a .exe disguised as .jpg
├─ SVG files can contain embedded JavaScript (XSS vector)
├─ OWASP: "Validate file content, not just extension"
│
CLAMAV APPROACH:
├─ ClamAV daemon (clamd) runs as a sidecar container
├─ Node.js sends buffer to clamd via TCP socket (port 3310)
├─ clamd scans in ~50-200ms for typical upload sizes
├─ If infected: reject upload with 400 Bad Request
├─ If clean: proceed with processing pipeline
│
├─ clamscan npm package: Node.js client for clamd
│  ├─ Supports: TCP socket, Unix socket, or local binary
│  ├─ Returns: { isInfected: boolean, viruses: string[] }
│  └─ Handles timeouts and connection errors gracefully
│
WHY OPTIONAL:
├─ DEV: CLAM_AV_ENABLED=false (skip scanning in development)
├─ PROD: CLAM_AV_ENABLED=true (mandatory in production)
├─ ClamAV container adds ~200 MB RAM overhead
└─ Signature updates: freshclam runs daily inside ClamAV container
```

---

## 4. StorageModule — The Global File Layer

```typescript
// src/storage/storage.module.ts

import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { StorageService } from './services/storage.service';
import { FileMetadataService } from './services/file-metadata.service';
import { ImageProcessingService } from './services/image-processing.service';
import { VirusScanService } from './services/virus-scan.service';
import { FileCleanupProcessor } from './processors/file-cleanup.processor';
import { FileValidationPipe } from './pipes/file-validation.pipe';
import { STORAGE_DRIVER } from './constants';
import { LocalStorageDriver } from './drivers/local-storage.driver';
import { S3StorageDriver } from './drivers/s3-storage.driver';
import { MemoryStorageDriver } from './drivers/memory-storage.driver';
import { BullModule } from '@nestjs/bullmq';

@Global()
@Module({
  imports: [
    ConfigModule,
    BullModule.registerQueue({ name: 'file-cleanup' }),
  ],
  providers: [
    // Driver factory — selects implementation based on STORAGE_DRIVER env var
    {
      provide: STORAGE_DRIVER,
      useFactory: (config: ConfigService) => {
        const driver = config.get<string>('STORAGE_DRIVER', 'local');
        switch (driver) {
          case 's3':
            return new S3StorageDriver(config);
          case 'memory':
            return new MemoryStorageDriver();
          case 'local':
          default:
            return new LocalStorageDriver(config);
        }
      },
      inject: [ConfigService],
    },
    StorageService,
    FileMetadataService,
    ImageProcessingService,
    VirusScanService,
    FileValidationPipe,
    FileCleanupProcessor,
  ],
  exports: [
    StorageService,
    FileMetadataService,
    ImageProcessingService,
    VirusScanService,
    FileValidationPipe,
  ],
})
export class StorageModule {}
```

```
MODULE ARCHITECTURE:
├─ @Global() — injected once, available everywhere (same as DatabaseModule, RedisModule)
├─ STORAGE_DRIVER token — factory pattern selects driver at boot time
├─ StorageService — high-level API (upload, download, delete, getUrl)
│  ├─ Delegates to STORAGE_DRIVER for actual I/O
│  ├─ Handles FileMetadata CRUD (every upload tracked in PostgreSQL)
│  ├─ Enforces tenant-scoped key prefixes
│  └─ Emits domain events (file.uploaded, file.deleted)
├─ FileMetadataService — Prisma CRUD for FileMetadata model
├─ ImageProcessingService — sharp wrapper (resize, crop, format conversion)
├─ VirusScanService — ClamAV client (scan buffer for malware)
├─ FileValidationPipe — NestJS pipe for multipart uploads (reusable across controllers)
└─ FileCleanupProcessor — BullMQ worker that deletes expired files
```

---

## 5. Storage Driver Interface — Local vs S3

```typescript
// src/storage/interfaces/storage-driver.interface.ts

export interface UploadOptions {
  bucket: StorageBucket;
  key: string;
  buffer: Buffer;
  contentType: string;
  metadata?: Record<string, string>;
  encryption?: 'SSE-S3' | 'SSE-KMS';
  kmsKeyId?: string;
  cacheControl?: string;
}

export interface PresignedUrlOptions {
  bucket: StorageBucket;
  key: string;
  expiresIn: number;       // seconds
  responseContentType?: string;
  responseContentDisposition?: string;
}

export interface DeleteOptions {
  bucket: StorageBucket;
  key: string;
}

export interface StorageDriverInterface {
  upload(options: UploadOptions): Promise<{ url: string; etag: string }>;
  getPresignedUrl(options: PresignedUrlOptions): Promise<string>;
  getPublicUrl(bucket: StorageBucket, key: string): Promise<string>;
  delete(options: DeleteOptions): Promise<void>;
  deleteMany(options: DeleteOptions[]): Promise<void>;
  exists(bucket: StorageBucket, key: string): Promise<boolean>;
  getMetadata(bucket: StorageBucket, key: string): Promise<ObjectMetadata>;
  copy(source: { bucket: StorageBucket; key: string }, dest: { bucket: StorageBucket; key: string }): Promise<void>;
}

export type StorageBucket = 'assets' | 'exports' | 'backups';

export interface ObjectMetadata {
  contentType: string;
  contentLength: number;
  lastModified: Date;
  etag: string;
  metadata: Record<string, string>;
}
```

### S3 Storage Driver

```typescript
// src/storage/drivers/s3-storage.driver.ts

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  HeadObjectCommand,
  CopyObjectCommand,
  ServerSideEncryption,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import {
  StorageDriverInterface,
  UploadOptions,
  PresignedUrlOptions,
  DeleteOptions,
  StorageBucket,
  ObjectMetadata,
} from '../interfaces/storage-driver.interface';

@Injectable()
export class S3StorageDriver implements StorageDriverInterface {
  private readonly logger = new Logger(S3StorageDriver.name);
  private readonly client: S3Client;
  private readonly bucketMap: Record<StorageBucket, string>;
  private readonly cdnDomain: string;

  constructor(private readonly config: ConfigService) {
    this.client = new S3Client({
      region: config.getOrThrow<string>('AWS_REGION'),
      // Credentials from environment (IAM role in K8s, explicit in dev)
      ...(config.get<string>('AWS_ACCESS_KEY_ID') && {
        credentials: {
          accessKeyId: config.getOrThrow<string>('AWS_ACCESS_KEY_ID'),
          secretAccessKey: config.getOrThrow<string>('AWS_SECRET_ACCESS_KEY'),
        },
      }),
      // Connection configuration
      requestHandler: {
        connectionTimeout: 5000,
        socketTimeout: 30000,
      },
    });

    const env = config.get<string>('NODE_ENV', 'development');
    this.bucketMap = {
      assets: config.get<string>('S3_ASSETS_BUCKET', `mcp-${env}-assets`),
      exports: config.get<string>('S3_EXPORTS_BUCKET', `mcp-${env}-exports`),
      backups: config.get<string>('S3_BACKUPS_BUCKET', `mcp-${env}-backups`),
    };
    this.cdnDomain = config.get<string>('CDN_DOMAIN', '');
  }

  async upload(options: UploadOptions): Promise<{ url: string; etag: string }> {
    const bucketName = this.bucketMap[options.bucket];

    const command = new PutObjectCommand({
      Bucket: bucketName,
      Key: options.key,
      Body: options.buffer,
      ContentType: options.contentType,
      Metadata: options.metadata,
      ServerSideEncryption: options.encryption === 'SSE-KMS'
        ? ServerSideEncryption.aws_kms
        : ServerSideEncryption.AES256,
      ...(options.kmsKeyId && { SSEKMSKeyId: options.kmsKeyId }),
      ...(options.cacheControl && { CacheControl: options.cacheControl }),
    });

    const result = await this.client.send(command);

    const url = options.bucket === 'assets' && this.cdnDomain
      ? `https://${this.cdnDomain}/${options.key}`
      : `https://${bucketName}.s3.amazonaws.com/${options.key}`;

    return { url, etag: result.ETag ?? '' };
  }

  async getPresignedUrl(options: PresignedUrlOptions): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucketMap[options.bucket],
      Key: options.key,
      ...(options.responseContentType && {
        ResponseContentType: options.responseContentType,
      }),
      ...(options.responseContentDisposition && {
        ResponseContentDisposition: options.responseContentDisposition,
      }),
    });

    return getSignedUrl(this.client, command, {
      expiresIn: options.expiresIn,
    });
  }

  async getPublicUrl(bucket: StorageBucket, key: string): Promise<string> {
    if (bucket === 'assets' && this.cdnDomain) {
      return `https://${this.cdnDomain}/${key}`;
    }
    return `https://${this.bucketMap[bucket]}.s3.amazonaws.com/${key}`;
  }

  async delete(options: DeleteOptions): Promise<void> {
    await this.client.send(new DeleteObjectCommand({
      Bucket: this.bucketMap[options.bucket],
      Key: options.key,
    }));
  }

  async deleteMany(options: DeleteOptions[]): Promise<void> {
    // Group by bucket (S3 DeleteObjects works per-bucket)
    const byBucket = new Map<string, string[]>();
    for (const opt of options) {
      const bucket = this.bucketMap[opt.bucket];
      if (!byBucket.has(bucket)) byBucket.set(bucket, []);
      byBucket.get(bucket)!.push(opt.key);
    }

    for (const [bucket, keys] of byBucket) {
      // S3 DeleteObjects supports max 1000 keys per request
      for (let i = 0; i < keys.length; i += 1000) {
        const batch = keys.slice(i, i + 1000);
        await this.client.send(new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: batch.map(key => ({ Key: key })),
            Quiet: true,
          },
        }));
      }
    }
  }

  async exists(bucket: StorageBucket, key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({
        Bucket: this.bucketMap[bucket],
        Key: key,
      }));
      return true;
    } catch (error: any) {
      if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
        return false;
      }
      throw error;
    }
  }

  async getMetadata(bucket: StorageBucket, key: string): Promise<ObjectMetadata> {
    const result = await this.client.send(new HeadObjectCommand({
      Bucket: this.bucketMap[bucket],
      Key: key,
    }));

    return {
      contentType: result.ContentType ?? 'application/octet-stream',
      contentLength: result.ContentLength ?? 0,
      lastModified: result.LastModified ?? new Date(),
      etag: result.ETag ?? '',
      metadata: (result.Metadata as Record<string, string>) ?? {},
    };
  }

  async copy(
    source: { bucket: StorageBucket; key: string },
    dest: { bucket: StorageBucket; key: string },
  ): Promise<void> {
    await this.client.send(new CopyObjectCommand({
      Bucket: this.bucketMap[dest.bucket],
      Key: dest.key,
      CopySource: `${this.bucketMap[source.bucket]}/${source.key}`,
    }));
  }
}
```

### Local Storage Driver

```typescript
// src/storage/drivers/local-storage.driver.ts

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdir, writeFile, unlink, access, readFile, copyFile, stat } from 'fs/promises';
import { join, dirname } from 'path';
import { randomUUID } from 'crypto';
import {
  StorageDriverInterface,
  UploadOptions,
  PresignedUrlOptions,
  DeleteOptions,
  StorageBucket,
  ObjectMetadata,
} from '../interfaces/storage-driver.interface';

@Injectable()
export class LocalStorageDriver implements StorageDriverInterface {
  private readonly logger = new Logger(LocalStorageDriver.name);
  private readonly baseDir: string;
  private readonly publicUrl: string;

  constructor(private readonly config: ConfigService) {
    this.baseDir = config.get<string>('LOCAL_STORAGE_DIR', './uploads');
    this.publicUrl = config.get<string>('PUBLIC_URL', 'http://localhost:3000');
  }

  async upload(options: UploadOptions): Promise<{ url: string; etag: string }> {
    const filePath = join(this.baseDir, options.bucket, options.key);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, options.buffer);

    const url = `${this.publicUrl}/uploads/${options.bucket}/${options.key}`;
    const etag = randomUUID();

    return { url, etag };
  }

  async getPresignedUrl(options: PresignedUrlOptions): Promise<string> {
    // Local driver: return direct URL (no presigning needed in dev)
    return `${this.publicUrl}/uploads/${options.bucket}/${options.key}`;
  }

  async getPublicUrl(bucket: StorageBucket, key: string): Promise<string> {
    return `${this.publicUrl}/uploads/${bucket}/${key}`;
  }

  async delete(options: DeleteOptions): Promise<void> {
    const filePath = join(this.baseDir, options.bucket, options.key);
    try {
      await unlink(filePath);
    } catch (error: any) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async deleteMany(options: DeleteOptions[]): Promise<void> {
    await Promise.allSettled(options.map(opt => this.delete(opt)));
  }

  async exists(bucket: StorageBucket, key: string): Promise<boolean> {
    try {
      await access(join(this.baseDir, bucket, key));
      return true;
    } catch {
      return false;
    }
  }

  async getMetadata(bucket: StorageBucket, key: string): Promise<ObjectMetadata> {
    const filePath = join(this.baseDir, bucket, key);
    const stats = await stat(filePath);
    return {
      contentType: 'application/octet-stream',
      contentLength: stats.size,
      lastModified: stats.mtime,
      etag: '',
      metadata: {},
    };
  }

  async copy(
    source: { bucket: StorageBucket; key: string },
    dest: { bucket: StorageBucket; key: string },
  ): Promise<void> {
    const srcPath = join(this.baseDir, source.bucket, source.key);
    const destPath = join(this.baseDir, dest.bucket, dest.key);
    await mkdir(dirname(destPath), { recursive: true });
    await copyFile(srcPath, destPath);
  }
}
```

### Memory Storage Driver (Tests)

```typescript
// src/storage/drivers/memory-storage.driver.ts

import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  StorageDriverInterface,
  UploadOptions,
  PresignedUrlOptions,
  DeleteOptions,
  StorageBucket,
  ObjectMetadata,
} from '../interfaces/storage-driver.interface';

@Injectable()
export class MemoryStorageDriver implements StorageDriverInterface {
  private readonly store = new Map<string, { buffer: Buffer; options: UploadOptions }>();

  private makeKey(bucket: StorageBucket, key: string): string {
    return `${bucket}:${key}`;
  }

  async upload(options: UploadOptions): Promise<{ url: string; etag: string }> {
    const storeKey = this.makeKey(options.bucket, options.key);
    this.store.set(storeKey, { buffer: options.buffer, options });
    return { url: `memory://${options.bucket}/${options.key}`, etag: randomUUID() };
  }

  async getPresignedUrl(options: PresignedUrlOptions): Promise<string> {
    return `memory://${options.bucket}/${options.key}?expires=${options.expiresIn}`;
  }

  async getPublicUrl(bucket: StorageBucket, key: string): Promise<string> {
    return `memory://${bucket}/${key}`;
  }

  async delete(options: DeleteOptions): Promise<void> {
    this.store.delete(this.makeKey(options.bucket, options.key));
  }

  async deleteMany(options: DeleteOptions[]): Promise<void> {
    for (const opt of options) this.store.delete(this.makeKey(opt.bucket, opt.key));
  }

  async exists(bucket: StorageBucket, key: string): Promise<boolean> {
    return this.store.has(this.makeKey(bucket, key));
  }

  async getMetadata(bucket: StorageBucket, key: string): Promise<ObjectMetadata> {
    const entry = this.store.get(this.makeKey(bucket, key));
    if (!entry) throw new Error('NotFound');
    return {
      contentType: entry.options.contentType,
      contentLength: entry.buffer.length,
      lastModified: new Date(),
      etag: '',
      metadata: entry.options.metadata ?? {},
    };
  }

  async copy(
    source: { bucket: StorageBucket; key: string },
    dest: { bucket: StorageBucket; key: string },
  ): Promise<void> {
    const entry = this.store.get(this.makeKey(source.bucket, source.key));
    if (!entry) throw new Error('NotFound');
    this.store.set(this.makeKey(dest.bucket, dest.key), { ...entry });
  }

  // Test helpers
  getBuffer(bucket: StorageBucket, key: string): Buffer | undefined {
    return this.store.get(this.makeKey(bucket, key))?.buffer;
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}
```

---

## 6. S3 Bucket Architecture — Three Buckets

### Bucket Configuration (Terraform)

```hcl
# infrastructure/terraform/modules/storage/main.tf

resource "aws_s3_bucket" "assets" {
  bucket = "mcp-${var.environment}-assets"
  tags   = { Purpose = "permanent-assets", Environment = var.environment }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "assets" {
  bucket = aws_s3_bucket.assets.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"  # SSE-S3
    }
  }
}

resource "aws_s3_bucket_public_access_block" "assets" {
  bucket                  = aws_s3_bucket.assets.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
  # Assets served via CloudFront OAI, not public access
}

resource "aws_s3_bucket_cors_configuration" "assets" {
  bucket = aws_s3_bucket.assets.id
  cors_rule {
    allowed_headers = ["*"]
    allowed_methods = ["GET", "HEAD"]
    allowed_origins = [var.frontend_origin]
    max_age_seconds = 86400
  }
}

# --- Exports bucket (temporary files) ---

resource "aws_s3_bucket" "exports" {
  bucket = "mcp-${var.environment}-exports"
  tags   = { Purpose = "temporary-exports", Environment = var.environment }
}

resource "aws_s3_bucket_lifecycle_configuration" "exports" {
  bucket = aws_s3_bucket.exports.id
  rule {
    id     = "expire-exports"
    status = "Enabled"
    expiration { days = 30 }
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "exports" {
  bucket = aws_s3_bucket.exports.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "exports" {
  bucket                  = aws_s3_bucket.exports.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# --- Backups bucket (operational) ---

resource "aws_s3_bucket" "backups" {
  bucket = "mcp-${var.environment}-backups"
  tags   = { Purpose = "operational-backups", Environment = var.environment }
}

resource "aws_s3_bucket_versioning" "backups" {
  bucket = aws_s3_bucket.backups.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_lifecycle_configuration" "backups" {
  bucket = aws_s3_bucket.backups.id
  rule {
    id     = "tiered-storage"
    status = "Enabled"
    transition {
      days          = 7
      storage_class = "STANDARD_IA"
    }
    transition {
      days          = 35
      storage_class = "GLACIER"
    }
    expiration { days = 365 }
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "backups" {
  bucket = aws_s3_bucket.backups.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.backup_key.arn
    }
  }
}

resource "aws_kms_key" "backup_key" {
  description             = "MCP backup encryption key"
  deletion_window_in_days = 30
  enable_key_rotation     = true
}
```

### Bucket Comparison Matrix

```
                    ASSETS              EXPORTS             BACKUPS
─────────────────────────────────────────────────────────────────────
Purpose           Avatars, logos       Data exports,       DB dumps,
                                       DSAR, audit CSV     WAL, RDB

Lifecycle         Permanent            30-day auto-delete  7d→IA, 35d→Glacier
                  (deleted with user)  (S3 lifecycle rule) 365d expiry

Encryption        SSE-S3 (AES-256)     SSE-S3 (AES-256)    SSE-KMS

CDN               CloudFront ✓         None ✗              None ✗

Access            OAI → CloudFront     Presigned URLs      IAM role only
                  (public via CDN)     (1h–7d expiry)      (no user access)

Versioning        Off                  Off                 On

CORS              GET/HEAD from        None                None
                  frontend origin

Write frequency   Low (~10/day)        Medium (~50/day)    Low (~25/day)

Read frequency    High (~10K/day       Low (~100/day)      Rare (restore
                  via CDN)                                  only)

Avg object size   20-200 KB            1-50 MB             100 MB–5 GB

Est. storage      ~500 MB              ~2 GB (rotated)     ~500 GB
(100 tenants)

Cost/month        ~$0.02               ~$0.05              ~$15
```

---

## 7. FileMetadata Prisma Model

```prisma
// Added to prisma/schema.prisma

enum FilePurpose {
  AVATAR
  ORG_LOGO
  DATA_EXPORT
  DSAR_EXPORT
  AUDIT_EXPORT
  DB_BACKUP
  REDIS_BACKUP
  GEOIP_DATABASE
  DPA_DOCUMENT
  GENERAL
}

enum FileStatus {
  UPLOADING       // Upload in progress
  PROCESSING      // Image processing / virus scan
  ACTIVE          // Available for access
  EXPIRED         // Past expiresAt, pending deletion
  DELETED         // Soft-deleted, S3 object removed
  QUARANTINED     // Virus detected, blocked
}

model FileMetadata {
  id              String       @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  organizationId  String?      @map("organization_id") @db.Uuid
  uploadedBy      String?      @map("uploaded_by") @db.Uuid
  bucket          String       @db.VarChar(50)        // 'assets' | 'exports' | 'backups'
  key             String       @db.VarChar(512)       // S3 object key
  originalName    String?      @map("original_name") @db.VarChar(255)
  mimeType        String       @map("mime_type") @db.VarChar(100)
  size            Int                                  // bytes
  purpose         FilePurpose
  status          FileStatus   @default(ACTIVE)
  url             String?      @db.VarChar(1024)      // CDN URL (assets) or null (exports)
  etag            String?      @db.VarChar(255)
  metadata        Json         @default("{}")          // arbitrary key-value (e.g. { width: 256, height: 256 })
  expiresAt       DateTime?    @map("expires_at")     // null = permanent, set = auto-delete
  createdAt       DateTime     @default(now()) @map("created_at")
  updatedAt       DateTime     @updatedAt @map("updated_at")
  deletedAt       DateTime?    @map("deleted_at")

  // Relations
  organization    Organization? @relation(fields: [organizationId], references: [id])
  user            User?         @relation(fields: [uploadedBy], references: [id])

  @@index([organizationId, purpose])
  @@index([status, expiresAt])
  @@index([uploadedBy, purpose])
  @@index([bucket, key], name: "idx_file_bucket_key")
  @@map("file_metadata")
}
```

```
MODEL DESIGN RATIONALE:
├─ organizationId: nullable because backups are platform-level (no tenant)
├─ uploadedBy: nullable because backups are system-generated (no user)
├─ bucket + key: together uniquely identify the S3 object
├─ originalName: preserved for download Content-Disposition header
├─ purpose: enum enables per-purpose queries (e.g., "all DSAR exports for org X")
├─ status: lifecycle tracking (UPLOADING → PROCESSING → ACTIVE → EXPIRED → DELETED)
├─ url: cached CDN URL for assets (avoids regenerating), null for private files
├─ expiresAt: null for permanent files (avatars, logos), set for exports/temp files
├─ deletedAt: soft delete — metadata kept for audit, S3 object deleted
│
INDEXES:
├─ (organizationId, purpose): "show me all avatars for this org"
├─ (status, expiresAt): cleanup job query: "expired files to delete"
├─ (uploadedBy, purpose): "show me all files this user uploaded"
└─ (bucket, key): unique lookup for S3 event processing
│
RLS: FileMetadata is tenant-scoped via organizationId
└─ Added to the 34+1 = 35 tenant-scoped tables with RLS policies
```

---

## 8. Upload Pipeline — From HTTP to Storage

```typescript
// src/storage/services/storage.service.ts

import { Inject, Injectable, Logger, BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { STORAGE_DRIVER } from '../constants';
import { StorageDriverInterface, StorageBucket } from '../interfaces/storage-driver.interface';
import { FileMetadataService } from './file-metadata.service';
import { VirusScanService } from './virus-scan.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { TenantContext } from '../../multi-tenancy/tenant-context';

export interface UploadFileOptions {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  bucket: StorageBucket;
  keyPrefix: string;         // e.g., 'avatars', 'exports/data'
  purpose: FilePurpose;
  extension: string;         // e.g., 'webp', 'json', 'csv'
  uploadedBy?: string;       // userId (null for system uploads)
  expiresAt?: Date;          // null = permanent
  metadata?: Record<string, string>;
  skipVirusScan?: boolean;   // true for system-generated files (exports, backups)
  cacheControl?: string;     // e.g., 'public, max-age=2592000, immutable'
  encryption?: 'SSE-S3' | 'SSE-KMS';
  kmsKeyId?: string;
}

export interface UploadResult {
  fileId: string;            // FileMetadata.id (UUID)
  url: string;               // CDN URL (assets) or internal URL
  key: string;               // S3 key
  bucket: StorageBucket;
  size: number;
}

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);

  constructor(
    @Inject(STORAGE_DRIVER) private readonly driver: StorageDriverInterface,
    private readonly fileMetadataService: FileMetadataService,
    private readonly virusScanService: VirusScanService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async upload(options: UploadFileOptions): Promise<UploadResult> {
    const orgId = TenantContext.currentOrgId();
    const rand = randomUUID().slice(0, 8);
    const key = orgId
      ? `tenants/${orgId}/${options.keyPrefix}/${rand}.${options.extension}`
      : `system/${options.keyPrefix}/${rand}.${options.extension}`;

    // 1. Virus scan (skip for system-generated files)
    if (!options.skipVirusScan) {
      const scanResult = await this.virusScanService.scan(options.buffer);
      if (scanResult.isInfected) {
        this.logger.warn(`Malware detected in upload: ${scanResult.viruses.join(', ')}`, {
          purpose: options.purpose,
          uploadedBy: options.uploadedBy,
          organizationId: orgId,
        });

        // Track quarantined file for audit
        await this.fileMetadataService.create({
          organizationId: orgId,
          uploadedBy: options.uploadedBy,
          bucket: options.bucket,
          key,
          originalName: options.originalName,
          mimeType: options.mimeType,
          size: options.buffer.length,
          purpose: options.purpose,
          status: 'QUARANTINED',
          metadata: { viruses: scanResult.viruses },
        });

        throw new BadRequestException('File rejected: malware detected.');
      }
    }

    // 2. Upload to storage driver
    const { url, etag } = await this.driver.upload({
      bucket: options.bucket,
      key,
      buffer: options.buffer,
      contentType: options.mimeType,
      metadata: options.metadata,
      encryption: options.encryption ?? 'SSE-S3',
      kmsKeyId: options.kmsKeyId,
      cacheControl: options.cacheControl,
    });

    // 3. Create metadata record
    const fileMetadata = await this.fileMetadataService.create({
      organizationId: orgId,
      uploadedBy: options.uploadedBy,
      bucket: options.bucket,
      key,
      originalName: options.originalName,
      mimeType: options.mimeType,
      size: options.buffer.length,
      purpose: options.purpose,
      status: 'ACTIVE',
      url: options.bucket === 'assets' ? url : null,
      etag,
      metadata: options.metadata ? options.metadata : undefined,
      expiresAt: options.expiresAt,
    });

    // 4. Emit domain event
    this.eventEmitter.emit('file.uploaded', {
      fileId: fileMetadata.id,
      organizationId: orgId,
      purpose: options.purpose,
      size: options.buffer.length,
      uploadedBy: options.uploadedBy,
    });

    this.logger.log(`File uploaded: ${key} (${options.buffer.length} bytes)`, {
      fileId: fileMetadata.id,
      bucket: options.bucket,
      purpose: options.purpose,
    });

    return {
      fileId: fileMetadata.id,
      url,
      key,
      bucket: options.bucket,
      size: options.buffer.length,
    };
  }

  async getDownloadUrl(fileId: string, expiresIn: number = 3600): Promise<string> {
    const file = await this.fileMetadataService.findById(fileId);

    if (file.status !== 'ACTIVE') {
      throw new BadRequestException('File is not available for download.');
    }

    // Assets: return CDN URL directly
    if (file.bucket === 'assets' && file.url) {
      return file.url;
    }

    // Exports: generate presigned URL
    return this.driver.getPresignedUrl({
      bucket: file.bucket as StorageBucket,
      key: file.key,
      expiresIn,
      responseContentDisposition: file.originalName
        ? `attachment; filename="${file.originalName}"`
        : undefined,
    });
  }

  async deleteFile(fileId: string): Promise<void> {
    const file = await this.fileMetadataService.findById(fileId);

    // Delete from storage
    await this.driver.delete({ bucket: file.bucket as StorageBucket, key: file.key });

    // Soft-delete metadata
    await this.fileMetadataService.softDelete(fileId);

    this.eventEmitter.emit('file.deleted', {
      fileId,
      organizationId: file.organizationId,
      purpose: file.purpose,
      key: file.key,
    });
  }

  async deleteFileByKey(bucket: StorageBucket, key: string): Promise<void> {
    await this.driver.delete({ bucket, key });
    await this.fileMetadataService.softDeleteByKey(bucket, key);
  }

  async replaceFile(
    existingFileId: string,
    newOptions: UploadFileOptions,
  ): Promise<UploadResult> {
    // Upload new file first (atomic: new file exists before old is deleted)
    const result = await this.upload(newOptions);

    // Delete old file
    await this.deleteFile(existingFileId);

    return result;
  }

  async getStorageUsage(organizationId: string): Promise<{
    totalBytes: number;
    fileCount: number;
    byPurpose: Record<string, { bytes: number; count: number }>;
  }> {
    return this.fileMetadataService.getUsageByOrg(organizationId);
  }
}
```

---

## 9. Multer Configuration — Memory Storage & Limits

```typescript
// src/storage/config/multer.config.ts

import { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { memoryStorage } from 'multer';

export const UPLOAD_LIMITS = {
  avatar: {
    maxSize: 5 * 1024 * 1024,       // 5 MB
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
    fieldName: 'avatar',
  },
  logo: {
    maxSize: 10 * 1024 * 1024,      // 10 MB
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/svg+xml'],
    fieldName: 'logo',
  },
  document: {
    maxSize: 25 * 1024 * 1024,      // 25 MB
    allowedMimeTypes: [
      'application/pdf',
      'application/json',
      'text/csv',
      'text/plain',
    ],
    fieldName: 'document',
  },
  general: {
    maxSize: 50 * 1024 * 1024,      // 50 MB
    allowedMimeTypes: [
      'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml',
      'application/pdf',
      'application/json',
      'text/csv', 'text/plain',
    ],
    fieldName: 'file',
  },
} as const;

export type UploadCategory = keyof typeof UPLOAD_LIMITS;

export function createMulterOptions(category: UploadCategory): MulterOptions {
  const limits = UPLOAD_LIMITS[category];
  return {
    storage: memoryStorage(),
    limits: {
      fileSize: limits.maxSize,
      files: 1,
    },
  };
}
```

```
WHY MEMORY STORAGE (NOT DISK):
├─ Files are processed in-memory by sharp anyway → no disk I/O advantage
├─ Multi-pod K8s: disk storage is ephemeral per pod → file disappears on restart
├─ Memory storage: buffer available immediately → pass to sharp, then to S3
├─ Max 50 MB buffer → well within pod memory limits (512 MB–1 GB)
├─ No temp file cleanup needed (buffer is GC'd after request completes)
│
WHY NOT STREAM TO S3 DIRECTLY:
├─ We need to virus-scan the FULL file before storage
├─ We need to process images (sharp needs full buffer for resize)
├─ For small files (<50 MB), memory buffer is simpler and faster
├─ Streaming would be warranted for files >100 MB — not our use case
└─ If we ever need large file uploads: switch to multipart S3 upload with presigned URLs
```

---

## 10. MIME Type Validation — Content-Based Detection

```typescript
// src/storage/pipes/file-validation.pipe.ts

import { PipeTransform, Injectable, BadRequestException, Logger } from '@nestjs/common';
import { fileTypeFromBuffer } from 'file-type';
import { UPLOAD_LIMITS, UploadCategory } from '../config/multer.config';

@Injectable()
export class FileValidationPipe implements PipeTransform {
  private readonly logger = new Logger(FileValidationPipe.name);

  constructor(private readonly category: UploadCategory = 'general') {}

  static for(category: UploadCategory): FileValidationPipe {
    return new FileValidationPipe(category);
  }

  async transform(file: Express.Multer.File): Promise<Express.Multer.File> {
    if (!file) {
      throw new BadRequestException('No file uploaded.');
    }

    const limits = UPLOAD_LIMITS[this.category];

    // 1. Size check (multer already enforces, but double-check)
    if (file.size > limits.maxSize) {
      throw new BadRequestException(
        `File too large. Maximum: ${Math.round(limits.maxSize / 1024 / 1024)} MB.`,
      );
    }

    // 2. Content-based MIME detection (NOT trusting Content-Type header)
    const detected = await fileTypeFromBuffer(file.buffer);

    if (detected) {
      // Binary file: use detected MIME, not client-reported
      if (!limits.allowedMimeTypes.includes(detected.mime)) {
        throw new BadRequestException(
          `File type "${detected.mime}" is not allowed. Allowed: ${limits.allowedMimeTypes.join(', ')}`,
        );
      }
      // Override client-reported MIME with detected MIME
      file.mimetype = detected.mime;
    } else {
      // Text-based file (CSV, JSON, plain text): file-type can't detect these
      // Fall back to extension + Content-Type validation
      if (!limits.allowedMimeTypes.includes(file.mimetype)) {
        throw new BadRequestException(
          `File type "${file.mimetype}" is not allowed. Allowed: ${limits.allowedMimeTypes.join(', ')}`,
        );
      }
    }

    // 3. SVG-specific security: check for embedded scripts
    if (file.mimetype === 'image/svg+xml') {
      const content = file.buffer.toString('utf-8');
      const dangerousPatterns = [
        /<script/i,
        /on\w+\s*=/i,           // onclick=, onload=, etc.
        /javascript:/i,
        /data:text\/html/i,
        /<iframe/i,
        /<object/i,
        /<embed/i,
        /<foreignObject/i,
      ];
      for (const pattern of dangerousPatterns) {
        if (pattern.test(content)) {
          throw new BadRequestException('SVG contains potentially dangerous content.');
        }
      }
    }

    return file;
  }
}
```

```
MIME VALIDATION STRATEGY:
├─ NEVER trust Content-Type header from the client
│  └─ Attacker can send "Content-Type: image/jpeg" with an .exe payload
│
├─ file-type library (npm: file-type@^19.x):
│  ├─ Reads "magic bytes" — first few bytes of the file
│  ├─ JPEG starts with FF D8 FF, PNG starts with 89 50 4E 47
│  ├─ Works for binary formats (images, PDFs, ZIPs, etc.)
│  ├─ Returns: { ext: 'jpg', mime: 'image/jpeg' }
│  └─ Returns undefined for text-based formats (CSV, JSON, TXT)
│
├─ Text files (CSV, JSON, plain text):
│  ├─ file-type returns undefined (no magic bytes)
│  ├─ Fall back to Content-Type + extension validation
│  ├─ Text files are less dangerous (no executable payload)
│  └─ Additional validation happens at the consumer level (JSON.parse, CSV parse)
│
├─ SVG files:
│  ├─ Technically XML text → file-type may or may not detect
│  ├─ SVGs can contain <script> tags → XSS vector
│  ├─ SVGs can contain onclick handlers → XSS vector
│  ├─ SVGs can contain <foreignObject> → HTML injection
│  └─ We scan for dangerous patterns and reject if found
│
└─ OVERRIDE: file.mimetype is replaced with detected MIME
   └─ Downstream code (sharp, S3 metadata) uses the real type
```

---

## 11. Virus Scanning — ClamAV Integration

```typescript
// src/storage/services/virus-scan.service.ts

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import NodeClam from 'clamscan';

export interface ScanResult {
  isInfected: boolean;
  viruses: string[];
  scannedAt: Date;
}

@Injectable()
export class VirusScanService implements OnModuleInit {
  private readonly logger = new Logger(VirusScanService.name);
  private readonly enabled: boolean;
  private clam: any;

  constructor(private readonly config: ConfigService) {
    this.enabled = config.get<boolean>('CLAM_AV_ENABLED', false);
  }

  async onModuleInit(): Promise<void> {
    if (!this.enabled) {
      this.logger.log('Virus scanning disabled (CLAM_AV_ENABLED=false)');
      return;
    }

    try {
      this.clam = await new NodeClam().init({
        clamdscan: {
          host: this.config.get<string>('CLAM_AV_HOST', 'localhost'),
          port: this.config.get<number>('CLAM_AV_PORT', 3310),
          timeout: this.config.get<number>('CLAM_AV_TIMEOUT', 30000),
          localFallback: false,
          socket: null,
          multiscan: false,
          reloadDb: false,
          active: true,
          bypassTest: false,
        },
        preference: 'clamdscan',
      });
      this.logger.log('ClamAV connection established');
    } catch (error: any) {
      this.logger.error(`ClamAV initialization failed: ${error.message}`);
      // Don't crash the app — virus scanning degrades gracefully
      // Requests will proceed without scanning (logged as warning)
    }
  }

  async scan(buffer: Buffer): Promise<ScanResult> {
    if (!this.enabled || !this.clam) {
      this.logger.debug('Virus scan skipped (not enabled or not connected)');
      return { isInfected: false, viruses: [], scannedAt: new Date() };
    }

    try {
      const { isInfected, viruses } = await this.clam.scanStream(
        bufferToReadableStream(buffer),
      );

      return {
        isInfected: isInfected === true,
        viruses: viruses ?? [],
        scannedAt: new Date(),
      };
    } catch (error: any) {
      this.logger.error(`Virus scan failed: ${error.message}`);
      // Fail open in dev, fail closed in production
      const failClosed = this.config.get<string>('NODE_ENV') === 'production';
      if (failClosed) {
        throw new Error('Virus scan unavailable. Upload rejected for safety.');
      }
      return { isInfected: false, viruses: [], scannedAt: new Date() };
    }
  }
}

function bufferToReadableStream(buffer: Buffer): NodeJS.ReadableStream {
  const { Readable } = require('stream');
  return Readable.from(buffer);
}
```

```
CLAMAV DEPLOYMENT:

Docker Compose (local dev):
┌──────────────────────────────────────────────┐
│  clamav:                                      │
│    image: clamav/clamav:1.4                   │
│    ports: ["3310:3310"]                       │
│    volumes:                                   │
│      - clamav-data:/var/lib/clamav            │
│    healthcheck:                               │
│      test: ["CMD", "clamdcheck"]              │
│      interval: 60s                            │
│      timeout: 10s                             │
│    deploy:                                    │
│      resources:                               │
│        limits: { memory: 512M }               │
│        reservations: { memory: 256M }         │
└──────────────────────────────────────────────┘

Kubernetes (production):
├─ Sidecar container in API pod (NOT a separate deployment)
│  ├─ Why sidecar: low-latency TCP to localhost, no network hop
│  ├─ Resource limits: 256 MB request, 512 MB limit
│  └─ freshclam runs inside container (daily signature update)
├─ Shared emptyDir volume for virus definitions
└─ Health check: TCP probe on port 3310

PERFORMANCE:
├─ Scan latency: 50-200ms for <5 MB files
├─ Scan throughput: ~50 files/sec per ClamAV instance
├─ Memory: ~200-400 MB (virus definition database)
├─ CPU: negligible for small files, ~10% core for 50 MB
└─ Signature DB: ~300 MB, updated daily by freshclam
```

---

## 12. Image Processing — sharp Pipeline

```typescript
// src/storage/services/image-processing.service.ts

import { Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';

export interface AvatarProcessingResult {
  buffer: Buffer;
  width: number;
  height: number;
  format: string;
  size: number;
}

export interface LogoProcessingResult {
  buffer: Buffer;
  width: number;
  height: number;
  format: string;
  size: number;
}

export interface ThumbnailResult {
  buffer: Buffer;
  width: number;
  height: number;
}

@Injectable()
export class ImageProcessingService {
  private readonly logger = new Logger(ImageProcessingService.name);

  async processAvatar(inputBuffer: Buffer): Promise<AvatarProcessingResult> {
    const result = await sharp(inputBuffer)
      .resize(256, 256, {
        fit: 'cover',
        position: 'centre',
      })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });

    return {
      buffer: result.data,
      width: result.info.width,
      height: result.info.height,
      format: 'webp',
      size: result.info.size,
    };
  }

  async processLogo(inputBuffer: Buffer, mimeType: string): Promise<LogoProcessingResult> {
    // SVG logos: sanitize and pass through (no rasterization)
    if (mimeType === 'image/svg+xml') {
      return {
        buffer: inputBuffer,
        width: 0,
        height: 0,
        format: 'svg',
        size: inputBuffer.length,
      };
    }

    // Raster logos: resize to max 512px, preserve aspect ratio and transparency
    const result = await sharp(inputBuffer)
      .resize(512, 512, {
        fit: 'inside',           // Preserve aspect ratio (no crop)
        withoutEnlargement: true, // Don't upscale small logos
      })
      .webp({ quality: 90, alphaQuality: 100 })  // Preserve transparency
      .toBuffer({ resolveWithObject: true });

    return {
      buffer: result.data,
      width: result.info.width,
      height: result.info.height,
      format: 'webp',
      size: result.info.size,
    };
  }

  async generateThumbnail(
    inputBuffer: Buffer,
    width: number = 100,
    height: number = 100,
  ): Promise<ThumbnailResult> {
    const result = await sharp(inputBuffer)
      .resize(width, height, { fit: 'cover', position: 'centre' })
      .webp({ quality: 60 })
      .toBuffer({ resolveWithObject: true });

    return {
      buffer: result.data,
      width: result.info.width,
      height: result.info.height,
    };
  }

  async getImageMetadata(buffer: Buffer): Promise<{
    width: number;
    height: number;
    format: string;
    hasAlpha: boolean;
    size: number;
  }> {
    const metadata = await sharp(buffer).metadata();
    return {
      width: metadata.width ?? 0,
      height: metadata.height ?? 0,
      format: metadata.format ?? 'unknown',
      hasAlpha: metadata.hasAlpha ?? false,
      size: buffer.length,
    };
  }
}
```

```
SHARP PROCESSING REFERENCE:

AVATAR PIPELINE:
├─ Input: JPEG/PNG/WebP/GIF (max 5 MB)
├─ Resize: 256×256, fit: 'cover' (crop to fill square)
├─ Position: 'centre' (center crop, not top-left)
├─ Output: WebP, quality 80 → ~20-60 KB
├─ EXIF: stripped automatically by sharp
├─ Processing time: ~30-80ms
└─ Used by: Settings/Profile module (POST /api/v1/me/avatar)

LOGO PIPELINE:
├─ Input: JPEG/PNG/WebP/SVG (max 10 MB)
├─ SVG: pass through after security scan (no rasterization)
├─ Raster: resize to max 512×512, fit: 'inside' (preserve aspect ratio)
├─ withoutEnlargement: true (small logos stay small)
├─ Output: WebP with alpha, quality 90 → ~50-200 KB
├─ Transparency: preserved (alphaQuality: 100)
├─ Processing time: ~30-80ms
└─ Used by: Tenant Provisioning, Onboarding, Settings (org branding)

WHY SHARP (NOT ALTERNATIVES):
├─ sharp: libvips backend, ~50ms for resize+convert
├─ Jimp: pure JS, ~500ms for same operation (10x slower)
├─ canvas: requires system-level Cairo installation
├─ ImageMagick: process spawning, shell injection risk
├─ sharp: prebuilt binaries via npm, zero external deps
├─ sharp: used by Next.js Image Optimization, Gatsby, Strapi
└─ EXISTING: Settings/Profile plan already chose sharp (line 625)
```

---

## 13. Avatar Upload — End-to-End Flow

```typescript
// src/settings/controllers/profile.controller.ts (updated)
// This replaces the avatar upload logic from Settings/Profile plan

import {
  Controller, Post, UseGuards, UseInterceptors,
  UploadedFile, Req,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { createMulterOptions } from '../../storage/config/multer.config';
import { FileValidationPipe } from '../../storage/pipes/file-validation.pipe';
import { StorageService } from '../../storage/services/storage.service';
import { ImageProcessingService } from '../../storage/services/image-processing.service';
import { UserProfileService } from '../services/user-profile.service';
import { ApiConsumes, ApiBody } from '@nestjs/swagger';

@Controller('api/v1/me')
@UseGuards(AuthGuard)
export class ProfileController {
  constructor(
    private readonly storageService: StorageService,
    private readonly imageProcessingService: ImageProcessingService,
    private readonly profileService: UserProfileService,
  ) {}

  @Post('avatar')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { avatar: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(FileInterceptor('avatar', createMulterOptions('avatar')))
  async uploadAvatar(
    @UploadedFile(FileValidationPipe.for('avatar')) file: Express.Multer.File,
    @Req() req: any,
  ): Promise<{ avatarUrl: string }> {
    const userId = req.user.id;

    // 1. Process image (resize, crop, WebP conversion)
    const processed = await this.imageProcessingService.processAvatar(file.buffer);

    // 2. Find and delete existing avatar
    const existingAvatar = await this.profileService.getCurrentAvatarFileId(userId);

    // 3. Upload to storage (includes virus scan)
    const result = await this.storageService.upload({
      buffer: processed.buffer,
      originalName: file.originalname,
      mimeType: 'image/webp',
      bucket: 'assets',
      keyPrefix: 'avatars',
      purpose: 'AVATAR',
      extension: 'webp',
      uploadedBy: userId,
      cacheControl: 'public, max-age=2592000, immutable',
      metadata: {
        width: String(processed.width),
        height: String(processed.height),
        originalMime: file.mimetype,
      },
    });

    // 4. Delete old avatar (after new one is confirmed)
    if (existingAvatar) {
      await this.storageService.deleteFile(existingAvatar);
    }

    // 5. Update user profile with new URL
    await this.profileService.updateAvatarUrl(userId, result.url);

    return { avatarUrl: result.url };
  }
}
```

```
AVATAR UPLOAD CONTRACT:
├─ Endpoint: POST /api/v1/me/avatar
├─ Auth: JWT (logged-in user)
├─ Content-Type: multipart/form-data
├─ Field name: "avatar"
├─ Max size: 5 MB
├─ Allowed types: JPEG, PNG, WebP, GIF
├─ Output: 256×256 WebP, ~20-60 KB
├─ Storage: S3 assets bucket → tenants/{orgId}/avatars/{userId}-{rand}.webp
├─ CDN: CloudFront URL → https://cdn.example.com/tenants/.../avatars/...
├─ Cache: immutable, 30-day max-age (new upload = new key)
├─ Response: { avatarUrl: "https://cdn.example.com/..." }
│
WHAT CHANGES FROM SETTINGS/PROFILE PLAN:
├─ BEFORE: local filesystem upload, no S3, no CDN, no virus scan
├─ AFTER: StorageService → S3 → CloudFront, with virus scan + MIME validation
├─ BEFORE: sharp + manual file write to ./uploads/avatars/
├─ AFTER: ImageProcessingService → StorageService.upload()
├─ Settings/Profile plan's AvatarService logic is REPLACED by this flow
└─ The controller stays in Settings module, storage infra comes from StorageModule
```

---

## 14. Organization Logo Upload — End-to-End Flow

```typescript
// src/settings/controllers/org-settings.controller.ts (updated)

@Post('logo')
@ApiConsumes('multipart/form-data')
@UseGuards(AuthGuard, RolesGuard)
@Roles('OWNER', 'ADMIN')
@UseInterceptors(FileInterceptor('logo', createMulterOptions('logo')))
async uploadOrgLogo(
  @UploadedFile(FileValidationPipe.for('logo')) file: Express.Multer.File,
  @Req() req: any,
): Promise<{ logoUrl: string }> {
  const orgId = req.user.currentOrganizationId;

  // SVG: pass through (already sanitized in FileValidationPipe)
  // Raster: resize + WebP conversion
  const isSvg = file.mimetype === 'image/svg+xml';
  let uploadBuffer = file.buffer;
  let mimeType = file.mimetype;
  let extension = isSvg ? 'svg' : 'webp';

  if (!isSvg) {
    const processed = await this.imageProcessingService.processLogo(file.buffer, file.mimetype);
    uploadBuffer = processed.buffer;
    mimeType = 'image/webp';
  }

  // Find existing logo
  const existingLogo = await this.orgSettingsService.getCurrentLogoFileId(orgId);

  // Upload
  const result = await this.storageService.upload({
    buffer: uploadBuffer,
    originalName: file.originalname,
    mimeType,
    bucket: 'assets',
    keyPrefix: 'logos',
    purpose: 'ORG_LOGO',
    extension,
    uploadedBy: req.user.id,
    cacheControl: 'public, max-age=2592000, immutable',
    metadata: { originalMime: file.mimetype },
  });

  // Delete old logo
  if (existingLogo) {
    await this.storageService.deleteFile(existingLogo);
  }

  // Update org settings
  await this.orgSettingsService.updateLogoUrl(orgId, result.url);

  return { logoUrl: result.url };
}
```

```
LOGO UPLOAD CONTRACT:
├─ Endpoint: POST /api/v1/admin/settings/logo
├─ Auth: JWT, OWNER or ADMIN role
├─ Max size: 10 MB
├─ Allowed types: JPEG, PNG, WebP, SVG
├─ SVG: sanitized for XSS, stored as-is (no rasterization)
├─ Raster: max 512×512, preserve aspect ratio, WebP output
├─ Storage: S3 assets → tenants/{orgId}/logos/{orgId}-{rand}.webp|svg
├─ CDN: CloudFront URL
├─ Cache: immutable, 30-day max-age
├─ Response: { logoUrl: "https://cdn.example.com/..." }
│
REFERENCES:
├─ Onboarding plan (line 745): "Auto-completed when org.logoUrl is set"
├─ Tenant Provisioning (line 335): "logoUrl: null" in org creation
├─ Settings plan (line 1558): "logoUrl in branding settings"
└─ Compliance plan (line 670): "Avatar → POST /me/avatar"
```

---

## 15. Export File Storage — DSAR & Data Exports

```typescript
// src/storage/services/export-storage.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { StorageService, UploadResult } from './storage.service';
import { FilePurpose } from '@prisma/client';

@Injectable()
export class ExportStorageService {
  private readonly logger = new Logger(ExportStorageService.name);

  constructor(private readonly storageService: StorageService) {}

  async storeDataExport(
    organizationId: string,
    data: Buffer,
    format: 'json' | 'csv' = 'json',
    expiryHours: number = 24,
  ): Promise<UploadResult> {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + expiryHours);

    return this.storageService.upload({
      buffer: data,
      originalName: `data-export-${new Date().toISOString().slice(0, 10)}.${format}`,
      mimeType: format === 'json' ? 'application/json' : 'text/csv',
      bucket: 'exports',
      keyPrefix: 'exports/data',
      purpose: 'DATA_EXPORT',
      extension: format,
      expiresAt,
      skipVirusScan: true,   // System-generated, no user content
      encryption: 'SSE-S3',
    });
  }

  async storeDsarExport(
    dsarId: string,
    data: Buffer,
    expiryDays: number = 7,
  ): Promise<UploadResult> {
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + expiryDays);

    return this.storageService.upload({
      buffer: data,
      originalName: `dsar-${dsarId}.json`,
      mimeType: 'application/json',
      bucket: 'exports',
      keyPrefix: `exports/dsar/${dsarId}`,
      purpose: 'DSAR_EXPORT',
      extension: 'json',
      expiresAt,
      skipVirusScan: true,
      encryption: 'SSE-S3',
      metadata: { dsarId },
    });
  }

  async storeAuditExport(
    organizationId: string,
    data: Buffer,
    format: 'json' | 'csv',
    expiryHours: number = 24,
  ): Promise<UploadResult> {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + expiryHours);

    return this.storageService.upload({
      buffer: data,
      originalName: `audit-log-${new Date().toISOString().slice(0, 10)}.${format}`,
      mimeType: format === 'json' ? 'application/json' : 'text/csv',
      bucket: 'exports',
      keyPrefix: 'exports/audit',
      purpose: 'AUDIT_EXPORT',
      extension: format,
      expiresAt,
      skipVirusScan: true,
      encryption: 'SSE-S3',
    });
  }

  async getExportDownloadUrl(fileId: string, expiresIn: number = 3600): Promise<string> {
    return this.storageService.getDownloadUrl(fileId, expiresIn);
  }
}
```

```
EXPORT FILE LIFECYCLE:

Data Export (from Data Isolation plan):
├─ Trigger: Admin requests per-tenant data export
├─ Process: BullMQ data-export job → query all tenant data → JSON buffer
├─ Store: ExportStorageService.storeDataExport() → S3 exports bucket
├─ Deliver: Presigned S3 URL (24-hour expiry) sent to admin email
├─ Cleanup: S3 lifecycle rule (30 days) + BullMQ file-cleanup job
├─ BEFORE: Data Isolation plan had inline S3 putObject (plan line 1200)
└─ AFTER: Calls ExportStorageService.storeDataExport()

DSAR Export (from Compliance plan):
├─ Trigger: Data Subject Access Request processed
├─ Process: BullMQ dsar-processing job → collect PII → JSON buffer
├─ Store: ExportStorageService.storeDsarExport() → S3 exports bucket
├─ Deliver: Presigned S3 URL (7-day expiry) sent to requester
├─ Encryption: SSE-S3 at rest (Compliance plan line 2135)
├─ BEFORE: Compliance plan referenced "S3 signed URL" but no implementation
└─ AFTER: Uses shared ExportStorageService

Audit CSV/JSON Export (from Audit Log plan):
├─ Trigger: OWNER clicks "Export" in audit log UI
├─ Process: AuditExportService streams query → buffer → store
├─ Store: ExportStorageService.storeAuditExport() → S3 exports bucket
├─ Deliver: Presigned URL (24-hour expiry), streamed response also available
├─ BEFORE: Audit Log plan streamed directly from DB (plan line 2047)
├─ AFTER: Can ALSO store to S3 for later download (async export for large datasets)
└─ Small exports (<1 MB): still stream directly. Large exports: store → presigned URL
```

---

## 16. Backup File Storage — Database & Redis

```typescript
// src/storage/services/backup-storage.service.ts

import { Injectable, Logger } from '@nestjs/common';
import { StorageService, UploadResult } from './storage.service';
import { readFile } from 'fs/promises';

@Injectable()
export class BackupStorageService {
  private readonly logger = new Logger(BackupStorageService.name);

  constructor(private readonly storageService: StorageService) {}

  async storeDatabaseBackup(
    backupFilePath: string,
    backupType: 'full' | 'wal',
  ): Promise<UploadResult> {
    const buffer = await readFile(backupFilePath);
    const date = new Date().toISOString().slice(0, 10);

    return this.storageService.upload({
      buffer,
      originalName: backupType === 'full'
        ? `mcp-full-${date}.sql.gpg`
        : `wal-${Date.now()}.gz`,
      mimeType: 'application/octet-stream',
      bucket: 'backups',
      keyPrefix: backupType === 'full' ? `database/daily/${date}` : 'database/wal',
      purpose: 'DB_BACKUP',
      extension: backupType === 'full' ? 'sql.gpg' : 'gz',
      skipVirusScan: true,
      encryption: 'SSE-KMS',
      metadata: {
        backupType,
        sourceDatabase: 'mcp',
        timestamp: new Date().toISOString(),
      },
    });
  }

  async storeRedisSnapshot(snapshotFilePath: string): Promise<UploadResult> {
    const buffer = await readFile(snapshotFilePath);

    return this.storageService.upload({
      buffer,
      originalName: `dump-${Date.now()}.rdb`,
      mimeType: 'application/octet-stream',
      bucket: 'backups',
      keyPrefix: `redis/hourly/${new Date().toISOString().slice(0, 13)}`,
      purpose: 'REDIS_BACKUP',
      extension: 'rdb',
      skipVirusScan: true,
      encryption: 'SSE-KMS',
    });
  }
}
```

```
BACKUP STORAGE INTEGRATION:

Database Backups (from Database Operations plan):
├─ Database Ops (line 1664): "pg_basebackup: weekly full backup to S3"
├─ Database Ops (line 1665): "WAL archiving: continuous to S3"
├─ Database Ops (line 1668): "encrypted with gpg before S3 upload"
├─ Database Ops (line 1723): "Output: signed S3 URL (24-hour expiry)"
├─ BEFORE: Referenced S3 upload but no shared upload service
└─ AFTER: BackupStorageService.storeDatabaseBackup() → S3 backups bucket (SSE-KMS)

Redis Backups (from Redis Operations plan):
├─ Redis Ops (line 1690): "RDB snapshots: copy to S3 every hour"
├─ BEFORE: Direct S3 copy from Redis host
└─ AFTER: BackupStorageService.storeRedisSnapshot() → S3 backups bucket (SSE-KMS)

Encryption:
├─ Assets + Exports: SSE-S3 (AES-256, Amazon-managed key)
└─ Backups: SSE-KMS (AWS KMS customer-managed key)
   ├─ Key rotation: automatic (AWS KMS manages rotation)
   ├─ Key alias: alias/mcp-backup-key
   └─ Why KMS for backups: audit trail of key access, separation from data access
```

---

## 17. Download Pipeline — Presigned URLs & Streaming

```typescript
// src/storage/controllers/file.controller.ts

import {
  Controller, Get, Param, Res, UseGuards,
  NotFoundException, ForbiddenException,
} from '@nestjs/common';
import { Response } from 'express';
import { AuthGuard } from '../../auth/guards/auth.guard';
import { StorageService } from '../services/storage.service';
import { FileMetadataService } from '../services/file-metadata.service';
import { TenantContext } from '../../multi-tenancy/tenant-context';
import { ApiOperation, ApiParam } from '@nestjs/swagger';

@Controller('api/v1/files')
@UseGuards(AuthGuard)
export class FileController {
  constructor(
    private readonly storageService: StorageService,
    private readonly fileMetadataService: FileMetadataService,
  ) {}

  @Get(':fileId/download')
  @ApiOperation({ summary: 'Get a download URL for a file' })
  @ApiParam({ name: 'fileId', type: 'string', format: 'uuid' })
  async getDownloadUrl(
    @Param('fileId') fileId: string,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.fileMetadataService.findById(fileId);
    if (!file) throw new NotFoundException('File not found.');

    // Tenant isolation: file must belong to current org
    const orgId = TenantContext.currentOrgId();
    if (file.organizationId && file.organizationId !== orgId) {
      throw new ForbiddenException('Access denied.');
    }

    if (file.status !== 'ACTIVE') {
      throw new NotFoundException('File is no longer available.');
    }

    // Check expiry
    if (file.expiresAt && file.expiresAt < new Date()) {
      throw new NotFoundException('File has expired.');
    }

    // Assets: redirect to CDN
    if (file.bucket === 'assets' && file.url) {
      res.redirect(302, file.url);
      return;
    }

    // Exports: generate presigned URL and redirect
    const presignedUrl = await this.storageService.getDownloadUrl(fileId, 3600);
    res.redirect(302, presignedUrl);
  }
}
```

```
DOWNLOAD STRATEGIES:

STRATEGY 1: CDN REDIRECT (assets — avatars, logos)
├─ Client requests: GET /api/v1/files/{id}/download
├─ Server returns: 302 → https://cdn.example.com/tenants/.../avatars/...
├─ Client follows redirect → CDN serves file from edge cache
├─ Cache: 30 days, immutable (key changes on re-upload)
├─ Latency: <10ms from CDN edge
└─ WHY: No presigned URL overhead, CDN handles caching + distribution

STRATEGY 2: PRESIGNED URL REDIRECT (exports — DSAR, audit, data)
├─ Client requests: GET /api/v1/files/{id}/download
├─ Server generates: presigned S3 URL (1-hour expiry)
├─ Server returns: 302 → https://mcp-prod-exports.s3.amazonaws.com/...?X-Amz-Signature=...
├─ Client follows redirect → downloads directly from S3
├─ No CDN cache (private files, unique URLs)
├─ Latency: 50-200ms (S3 direct)
└─ WHY: Large files (1-50 MB) bypass API server, presigned ensures auth

STRATEGY 3: STREAMING (small inline content)
├─ For: audit log CSV preview, small JSON responses (<1 MB)
├─ Server streams from S3 → response (no redirect)
├─ Content-Disposition: inline (display) or attachment (download)
├─ Used by: Audit Log export endpoint (existing stream behavior preserved)
└─ WHY: Small enough that proxy streaming is acceptable, better UX for preview
```

---

## 18. CDN Integration — CloudFront for Assets

```
CLOUDFRONT DISTRIBUTION ARCHITECTURE:

┌─────────────────────────────────────────────────────────────────────┐
│                        CLOUDFRONT SETUP                              │
│                                                                     │
│  Distribution: cdn.example.com                                      │
│  ├─ Origin: mcp-{env}-assets.s3.amazonaws.com                      │
│  ├─ Origin Access Identity (OAI): CloudFront-only access to S3     │
│  │   └─ S3 bucket policy allows ONLY this OAI (no public access)   │
│  ├─ SSL: ACM certificate for cdn.example.com                       │
│  ├─ Protocol: HTTPS only (redirect HTTP → HTTPS)                   │
│  ├─ Viewer Protocol Policy: redirect-to-https                      │
│  │                                                                  │
│  ├─ Cache Behavior: Default (*)                                    │
│  │   ├─ TTL: min=86400 (1 day), default=2592000 (30 days)         │
│  │   ├─ Cache key: path only (no query strings, no headers)        │
│  │   ├─ Compress: Yes (gzip + brotli)                              │
│  │   ├─ Allowed methods: GET, HEAD                                 │
│  │   └─ Forward cookies: None                                      │
│  │                                                                  │
│  ├─ Custom error pages:                                            │
│  │   ├─ 403 → 404 (don't reveal S3 bucket existence)              │
│  │   └─ 500 → custom error page                                    │
│  │                                                                  │
│  ├─ CORS:                                                          │
│  │   ├─ Access-Control-Allow-Origin: frontend domain               │
│  │   └─ Access-Control-Allow-Methods: GET, HEAD                    │
│  │                                                                  │
│  └─ Cache Invalidation:                                            │
│      ├─ NOT used for avatar/logo re-upload (new key = cache bust)  │
│      ├─ Used for: emergency content removal (rare)                 │
│      └─ API: CloudFront CreateInvalidation (up to 1000 paths free) │
│                                                                     │
│  WHY CLOUDFRONT (NOT CLOUDFLARE FOR ASSETS):                       │
│  ├─ S3 is on AWS → same-region transfer is free                    │
│  ├─ OAI integration: S3 bucket stays fully private                 │
│  ├─ CloudFront → S3: zero egress cost (within AWS)                 │
│  ├─ Cloudflare → S3: S3 egress costs apply ($0.09/GB)             │
│  ├─ Cloudflare is still the WAF/CDN for the API + frontend         │
│  └─ CloudFront is ONLY for S3 asset delivery                       │
└─────────────────────────────────────────────────────────────────────┘
```

### Terraform for CloudFront

```hcl
# infrastructure/terraform/modules/cdn/main.tf

resource "aws_cloudfront_distribution" "assets" {
  origin {
    domain_name = aws_s3_bucket.assets.bucket_regional_domain_name
    origin_id   = "S3-assets"

    s3_origin_config {
      origin_access_identity = aws_cloudfront_origin_access_identity.assets.cloudfront_access_identity_path
    }
  }

  enabled             = true
  is_ipv6_enabled     = true
  default_root_object = ""
  aliases             = [var.cdn_domain]
  price_class         = "PriceClass_100"  # US, Canada, Europe

  default_cache_behavior {
    allowed_methods  = ["GET", "HEAD"]
    cached_methods   = ["GET", "HEAD"]
    target_origin_id = "S3-assets"
    compress         = true

    forwarded_values {
      query_string = false
      cookies { forward = "none" }
    }

    viewer_protocol_policy = "redirect-to-https"
    min_ttl                = 86400      # 1 day
    default_ttl            = 2592000    # 30 days
    max_ttl                = 31536000   # 1 year
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate.cdn.arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  restrictions {
    geo_restriction { restriction_type = "none" }
  }

  custom_error_response {
    error_code         = 403
    response_code      = 404
    response_page_path = "/404.html"
  }

  tags = { Purpose = "asset-cdn", Environment = var.environment }
}

resource "aws_cloudfront_origin_access_identity" "assets" {
  comment = "MCP assets OAI"
}

resource "aws_s3_bucket_policy" "assets" {
  bucket = aws_s3_bucket.assets.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { AWS = aws_cloudfront_origin_access_identity.assets.iam_arn }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.assets.arn}/*"
    }]
  })
}
```

---

## 19. Tenant-Scoped File Isolation

```
TENANT ISOLATION STRATEGY:

S3 KEY PREFIX CONVENTION:
├─ All tenant files: tenants/{organizationId}/...
├─ Platform files:   system/...
│
├─ WHY prefix-based isolation (not separate buckets per tenant):
│  ├─ S3 has a 100-bucket soft limit per account
│  ├─ Prefix-based: unlimited tenants, single bucket policy
│  ├─ IAM policies can scope to prefix: arn:aws:s3:::bucket/tenants/{orgId}/*
│  └─ S3 performance: prefix-based routing since 2018 (3,500 PUT/s per prefix)
│
├─ ENFORCEMENT POINTS:
│  ├─ StorageService.upload(): TenantContext.currentOrgId() → auto-prefix
│  │   └─ Modules NEVER construct S3 keys directly
│  ├─ StorageService.getDownloadUrl(): checks file.organizationId === current org
│  ├─ FileController.download(): checks file.organizationId before redirect
│  └─ FileMetadata RLS: PostgreSQL policy filters by organization_id
│
├─ CROSS-TENANT ACCESS: IMPOSSIBLE
│  ├─ Upload: key always prefixed with caller's orgId
│  ├─ Download: metadata lookup enforces orgId match
│  ├─ List: Prisma query scoped by RLS
│  └─ S3 direct: bucket is private (no public access)
│
└─ EXCEPTION: Platform admin can access any tenant's files
   └─ PlatformAdminGuard bypasses tenant check (like all admin routes)
```

### RLS Policy for FileMetadata

```sql
-- Migration: add RLS to file_metadata table
-- This is the 35th tenant-scoped table (34 from Database Ops + 1 new)

ALTER TABLE file_metadata ENABLE ROW LEVEL SECURITY;

CREATE POLICY file_metadata_tenant_isolation ON file_metadata
  USING (
    organization_id = current_setting('app.current_org_id', true)::uuid
    OR organization_id IS NULL  -- system files (backups) visible to platform admin
  );

CREATE POLICY file_metadata_insert_policy ON file_metadata
  FOR INSERT
  WITH CHECK (
    organization_id = current_setting('app.current_org_id', true)::uuid
    OR organization_id IS NULL
  );
```

---

## 20. File Quota Enforcement

```typescript
// src/storage/services/file-quota.service.ts

import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { FileMetadataService } from './file-metadata.service';
import { TenantConfigService } from '../../multi-tenancy/services/tenant-config.service';
import { TenantContext } from '../../multi-tenancy/tenant-context';

export interface StorageQuota {
  maxTotalBytes: number;          // Total storage per org
  maxFileSize: number;            // Max single file size
  maxAvatarSize: number;          // Max avatar file size
  maxLogoSize: number;            // Max logo file size
  maxExportSize: number;          // Max export file size
}

const PLAN_QUOTAS: Record<string, StorageQuota> = {
  free: {
    maxTotalBytes: 100 * 1024 * 1024,       // 100 MB
    maxFileSize: 5 * 1024 * 1024,           // 5 MB
    maxAvatarSize: 2 * 1024 * 1024,         // 2 MB
    maxLogoSize: 5 * 1024 * 1024,           // 5 MB
    maxExportSize: 50 * 1024 * 1024,        // 50 MB
  },
  starter: {
    maxTotalBytes: 500 * 1024 * 1024,       // 500 MB
    maxFileSize: 10 * 1024 * 1024,          // 10 MB
    maxAvatarSize: 5 * 1024 * 1024,         // 5 MB
    maxLogoSize: 10 * 1024 * 1024,          // 10 MB
    maxExportSize: 100 * 1024 * 1024,       // 100 MB
  },
  professional: {
    maxTotalBytes: 2 * 1024 * 1024 * 1024,  // 2 GB
    maxFileSize: 25 * 1024 * 1024,          // 25 MB
    maxAvatarSize: 5 * 1024 * 1024,         // 5 MB
    maxLogoSize: 10 * 1024 * 1024,          // 10 MB
    maxExportSize: 500 * 1024 * 1024,       // 500 MB
  },
  enterprise: {
    maxTotalBytes: 10 * 1024 * 1024 * 1024, // 10 GB
    maxFileSize: 50 * 1024 * 1024,          // 50 MB
    maxAvatarSize: 5 * 1024 * 1024,         // 5 MB
    maxLogoSize: 10 * 1024 * 1024,          // 10 MB
    maxExportSize: 1024 * 1024 * 1024,      // 1 GB
  },
};

@Injectable()
export class FileQuotaService {
  private readonly logger = new Logger(FileQuotaService.name);

  constructor(
    private readonly fileMetadataService: FileMetadataService,
    private readonly tenantConfigService: TenantConfigService,
  ) {}

  async checkQuota(fileSize: number, purpose: string): Promise<void> {
    const orgId = TenantContext.currentOrgId();
    if (!orgId) return; // System uploads (backups) have no tenant quota

    const plan = await this.tenantConfigService.getCurrentPlan(orgId);
    const quota = PLAN_QUOTAS[plan] ?? PLAN_QUOTAS.free;

    // Check per-file limit
    const maxForPurpose = purpose === 'AVATAR' ? quota.maxAvatarSize
      : purpose === 'ORG_LOGO' ? quota.maxLogoSize
      : purpose.includes('EXPORT') ? quota.maxExportSize
      : quota.maxFileSize;

    if (fileSize > maxForPurpose) {
      throw new BadRequestException(
        `File size ${formatBytes(fileSize)} exceeds limit of ${formatBytes(maxForPurpose)} for your plan.`,
      );
    }

    // Check total org storage
    const usage = await this.fileMetadataService.getTotalUsageByOrg(orgId);
    if (usage + fileSize > quota.maxTotalBytes) {
      throw new BadRequestException(
        `Storage quota exceeded. Used: ${formatBytes(usage)}, Limit: ${formatBytes(quota.maxTotalBytes)}. ` +
        'Upgrade your plan or delete unused files.',
      );
    }
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
```

```
QUOTA MODEL:
├─ Per-plan storage limits tied to Billing/Subscription tiers
├─ Checked BEFORE upload (fail fast, don't waste bandwidth)
├─ Per-file limits vary by purpose (avatar=5MB, export=50MB-1GB)
├─ Total org limit: free=100MB, starter=500MB, pro=2GB, enterprise=10GB
│
REFERENCES:
├─ Tenant Config/Quotas plan: defines quota enforcement pattern
│  └─ This follows the same TenantQuotaOverride pattern for custom limits
├─ Billing plan: plan tiers (free/starter/professional/enterprise)
└─ Platform Admin: storage usage visible in tenant detail view
```

---

## 21. Temporary File Expiry & Cleanup

```typescript
// src/storage/processors/file-cleanup.processor.ts

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { StorageService } from '../services/storage.service';
import { FileMetadataService } from '../services/file-metadata.service';
import { StorageBucket } from '../interfaces/storage-driver.interface';

@Processor('file-cleanup')
export class FileCleanupProcessor extends WorkerHost {
  private readonly logger = new Logger(FileCleanupProcessor.name);

  constructor(
    private readonly storageService: StorageService,
    private readonly fileMetadataService: FileMetadataService,
  ) {
    super();
  }

  async process(job: Job<{ batchSize?: number }>): Promise<{ deletedCount: number }> {
    const batchSize = job.data.batchSize ?? 100;
    this.logger.log(`Running file cleanup (batch: ${batchSize})`);

    // Find expired files
    const expiredFiles = await this.fileMetadataService.findExpired(batchSize);

    if (expiredFiles.length === 0) {
      this.logger.debug('No expired files to clean up');
      return { deletedCount: 0 };
    }

    // Batch delete from S3
    const deleteOps = expiredFiles.map(file => ({
      bucket: file.bucket as StorageBucket,
      key: file.key,
    }));

    try {
      await this.storageService.deleteFilesByKeys(deleteOps);
    } catch (error: any) {
      this.logger.error(`S3 batch delete failed: ${error.message}`);
      // Continue to soft-delete metadata even if S3 fails
      // S3 lifecycle rules are the backup cleanup mechanism
    }

    // Soft-delete metadata records
    const deletedCount = await this.fileMetadataService.softDeleteBatch(
      expiredFiles.map(f => f.id),
    );

    this.logger.log(`Cleaned up ${deletedCount} expired files`);
    return { deletedCount };
  }
}
```

```
CLEANUP ARCHITECTURE:

BullMQ Queue: file-cleanup
├─ Cron: every hour (0 * * * *)
├─ Batch size: 100 files per job
├─ Concurrency: 1 (sequential, no contention)
├─ Retries: 3, exponential backoff
├─ Leader election: only 1 pod runs cleanup cron
│
WHAT GETS CLEANED:
├─ Data exports:    expiresAt = createdAt + 24 hours
├─ DSAR exports:    expiresAt = createdAt + 7 days
├─ Audit exports:   expiresAt = createdAt + 24 hours
├─ Quarantined files: expiresAt = createdAt + 24 hours (malware records)
│
WHAT DOES NOT GET CLEANED BY THIS JOB:
├─ Avatars/logos: permanent (deleted when user/org deleted)
├─ Backups: managed by S3 lifecycle rules (7d→IA, 35d→Glacier, 365d expire)
│
DOUBLE PROTECTION:
├─ Layer 1: BullMQ file-cleanup job (hourly, from FileMetadata table)
├─ Layer 2: S3 lifecycle rules (exports bucket: 30-day auto-expire)
│  └─ Even if BullMQ misses files, S3 deletes them after 30 days
└─ Layer 3: Monthly audit job — cross-reference FileMetadata vs S3 objects
   └─ Finds orphaned S3 objects (metadata deleted, S3 object still exists)

REFERENCES:
├─ Background Job Infrastructure plan: file-cleanup queue registered
├─ Database Operations plan: 7 expired record cleanup jobs
└─ Cron schedule coordinated with maintenance window (2-4 AM UTC)
```

---

## 22. Frontend Upload Components

```typescript
// src/frontend/src/components/upload/AvatarUpload.tsx

import React, { useState } from 'react';
import { Upload, Avatar, message, Spin } from 'antd';
import { CameraOutlined, UserOutlined, LoadingOutlined } from '@ant-design/icons';
import type { UploadProps, RcFile } from 'antd/es/upload';
import { useAuth } from '../../hooks/useAuth';
import { apiClient } from '../../lib/api-client';

interface AvatarUploadProps {
  currentAvatarUrl?: string | null;
  onUploadComplete?: (avatarUrl: string) => void;
  size?: number;
}

export const AvatarUpload: React.FC<AvatarUploadProps> = ({
  currentAvatarUrl,
  onUploadComplete,
  size = 96,
}) => {
  const [uploading, setUploading] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState(currentAvatarUrl);
  const { user } = useAuth();

  const beforeUpload = (file: RcFile): boolean => {
    const isAllowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type);
    if (!isAllowed) {
      message.error('Only JPEG, PNG, WebP, and GIF files are allowed.');
      return false;
    }
    const isUnderLimit = file.size / 1024 / 1024 < 5;
    if (!isUnderLimit) {
      message.error('Image must be smaller than 5 MB.');
      return false;
    }
    return true;
  };

  const handleUpload: UploadProps['customRequest'] = async (options) => {
    const { file, onSuccess, onError } = options;
    setUploading(true);

    try {
      const formData = new FormData();
      formData.append('avatar', file as Blob);

      const response = await apiClient.post<{ avatarUrl: string }>(
        '/api/v1/me/avatar',
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } },
      );

      setAvatarUrl(response.data.avatarUrl);
      onUploadComplete?.(response.data.avatarUrl);
      onSuccess?.(response.data);
      message.success('Avatar updated successfully.');
    } catch (error: any) {
      const msg = error.response?.data?.message ?? 'Upload failed.';
      message.error(msg);
      onError?.(error);
    } finally {
      setUploading(false);
    }
  };

  return (
    <Upload
      name="avatar"
      showUploadList={false}
      beforeUpload={beforeUpload}
      customRequest={handleUpload}
      accept="image/jpeg,image/png,image/webp,image/gif"
    >
      <div style={{ cursor: 'pointer', position: 'relative', display: 'inline-block' }}>
        <Avatar
          src={avatarUrl}
          icon={<UserOutlined />}
          size={size}
          style={{ border: '2px solid var(--border-color, #d9d9d9)' }}
        />
        <div style={{
          position: 'absolute', bottom: 0, right: 0,
          background: 'var(--primary-color, #1890ff)',
          borderRadius: '50%', width: 28, height: 28,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          border: '2px solid var(--bg-color, #fff)',
        }}>
          {uploading
            ? <LoadingOutlined style={{ color: '#fff', fontSize: 14 }} />
            : <CameraOutlined style={{ color: '#fff', fontSize: 14 }} />}
        </div>
      </div>
    </Upload>
  );
};
```

```typescript
// src/frontend/src/components/upload/LogoUpload.tsx

import React, { useState } from 'react';
import { Upload, Button, message, Image, Space } from 'antd';
import { UploadOutlined, DeleteOutlined } from '@ant-design/icons';
import type { UploadProps, RcFile } from 'antd/es/upload';
import { apiClient } from '../../lib/api-client';

interface LogoUploadProps {
  currentLogoUrl?: string | null;
  onUploadComplete?: (logoUrl: string) => void;
  onRemove?: () => void;
}

export const LogoUpload: React.FC<LogoUploadProps> = ({
  currentLogoUrl,
  onUploadComplete,
  onRemove,
}) => {
  const [uploading, setUploading] = useState(false);
  const [logoUrl, setLogoUrl] = useState(currentLogoUrl);

  const beforeUpload = (file: RcFile): boolean => {
    const isAllowed = [
      'image/jpeg', 'image/png', 'image/webp', 'image/svg+xml',
    ].includes(file.type);
    if (!isAllowed) {
      message.error('Only JPEG, PNG, WebP, and SVG files are allowed.');
      return false;
    }
    const isUnderLimit = file.size / 1024 / 1024 < 10;
    if (!isUnderLimit) {
      message.error('Logo must be smaller than 10 MB.');
      return false;
    }
    return true;
  };

  const handleUpload: UploadProps['customRequest'] = async (options) => {
    const { file, onSuccess, onError } = options;
    setUploading(true);

    try {
      const formData = new FormData();
      formData.append('logo', file as Blob);

      const response = await apiClient.post<{ logoUrl: string }>(
        '/api/v1/admin/settings/logo',
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } },
      );

      setLogoUrl(response.data.logoUrl);
      onUploadComplete?.(response.data.logoUrl);
      onSuccess?.(response.data);
      message.success('Logo updated successfully.');
    } catch (error: any) {
      message.error(error.response?.data?.message ?? 'Upload failed.');
      onError?.(error);
    } finally {
      setUploading(false);
    }
  };

  return (
    <Space direction="vertical" align="center" size="middle">
      {logoUrl && (
        <Image
          src={logoUrl}
          alt="Organization logo"
          width={200}
          preview={false}
          style={{ borderRadius: 8, border: '1px solid var(--border-color, #d9d9d9)' }}
        />
      )}
      <Space>
        <Upload
          name="logo"
          showUploadList={false}
          beforeUpload={beforeUpload}
          customRequest={handleUpload}
          accept="image/jpeg,image/png,image/webp,image/svg+xml"
        >
          <Button icon={<UploadOutlined />} loading={uploading}>
            {logoUrl ? 'Replace Logo' : 'Upload Logo'}
          </Button>
        </Upload>
        {logoUrl && onRemove && (
          <Button icon={<DeleteOutlined />} danger onClick={onRemove}>
            Remove
          </Button>
        )}
      </Space>
    </Space>
  );
};
```

```
FRONTEND UPLOAD PATTERNS:

COMMON FEATURES:
├─ Client-side validation BEFORE upload (type + size)
│  └─ Prevents unnecessary server round-trips
├─ customRequest instead of action URL
│  └─ Uses apiClient (Axios) with interceptors (JWT, tenant, CSRF)
├─ Progress indicator (Spin/Loading icon during upload)
├─ Error handling with user-friendly messages
├─ Optimistic URL update (show new avatar/logo immediately)
└─ Ant Design Upload component with showUploadList={false}
   └─ Custom UI instead of default file list

UPLOAD FLOW:
1. User selects file → beforeUpload validates type + size
2. customRequest sends FormData to API endpoint
3. API returns { avatarUrl | logoUrl } on success
4. Component updates local state with new URL
5. Parent component notified via onUploadComplete callback

REFERENCES:
├─ Settings/Profile plan (line 1956): <Avatar> component
├─ Onboarding plan: logo upload in org profile step
└─ Platform Admin: avatar display in user management
```

---

## 23. How This Module Connects to All Others

```
┌──────────────────────────────────────────────────────────────────────┐
│                  FILE STORAGE — MODULE CONNECTIONS                    │
│                                                                      │
│  UPSTREAM (provides TO this module):                                 │
│  ──────────────────────────────────                                  │
│  Database Operations:                                                │
│  ├─ PrismaService: FileMetadata CRUD                                │
│  ├─ RLS: tenant isolation for file_metadata table                   │
│  └─ Migration: FileMetadata model, FilePurpose/FileStatus enums     │
│                                                                      │
│  Redis Operations:                                                   │
│  ├─ CacheService: presigned URL caching (avoid regeneration)        │
│  └─ Rate limiting: upload rate limit per tenant                     │
│                                                                      │
│  Background Job Infrastructure:                                      │
│  ├─ BullMQ: file-cleanup queue registration                         │
│  ├─ BaseProcessor: extends for FileCleanupProcessor                 │
│  └─ Cron: hourly cleanup trigger                                    │
│                                                                      │
│  API Gateway:                                                        │
│  ├─ multer: multipart/form-data parsing                             │
│  ├─ Timeout: 120s for file uploads (line 1247)                      │
│  └─ CSP: imgSrc allows CDN domain (line 488)                       │
│                                                                      │
│  Multi-Tenancy:                                                      │
│  ├─ TenantContext: orgId for key prefix                             │
│  └─ RLS via PrismaService: automatic query scoping                  │
│                                                                      │
│  Observability:                                                      │
│  ├─ Prometheus: upload/download/cleanup metrics                     │
│  ├─ Pino: structured logging for file operations                    │
│  └─ OpenTelemetry: tracing for upload pipeline spans                │
│                                                                      │
│  DOWNSTREAM (consumes FROM this module):                             │
│  ────────────────────────────────────────                            │
│  Settings & Profile:                                                 │
│  ├─ Avatar upload: POST /api/v1/me/avatar                          │
│  ├─ REPLACES: inline AvatarService with local filesystem            │
│  └─ NOW: StorageService.upload() + ImageProcessingService           │
│                                                                      │
│  Tenant Provisioning / Onboarding:                                   │
│  ├─ Logo upload: POST /api/v1/admin/settings/logo                  │
│  ├─ REPLACES: undefined logoUrl upload mechanism                    │
│  └─ Onboarding step "Company Profile" auto-completes when logo set  │
│                                                                      │
│  Compliance & Data Privacy:                                          │
│  ├─ DSAR export: ExportStorageService.storeDsarExport()             │
│  ├─ REPLACES: inline S3 putObject + getSignedUrl                   │
│  ├─ Data portability: export → S3 → presigned URL → email           │
│  └─ DPA PDF: stored as GENERAL purpose file                        │
│                                                                      │
│  Data Isolation:                                                     │
│  ├─ Per-tenant export: ExportStorageService.storeDataExport()       │
│  ├─ REPLACES: TenantDataExportService inline S3 calls              │
│  └─ Presigned URL delivery (24h expiry)                             │
│                                                                      │
│  Database Operations:                                                │
│  ├─ Backup upload: BackupStorageService.storeDatabaseBackup()       │
│  ├─ REPLACES: direct S3 upload scripts                             │
│  └─ SSE-KMS encryption for backup files                            │
│                                                                      │
│  Redis Operations:                                                   │
│  ├─ Snapshot upload: BackupStorageService.storeRedisSnapshot()      │
│  └─ REPLACES: direct S3 copy from Redis host                       │
│                                                                      │
│  Audit Log:                                                          │
│  ├─ Export storage: ExportStorageService.storeAuditExport()         │
│  ├─ FOR: large async exports (>1 MB)                                │
│  └─ Small exports: still stream directly (existing behavior)        │
│                                                                      │
│  Platform Admin:                                                     │
│  ├─ Storage usage: FileQuotaService.getStorageUsage() per tenant    │
│  └─ File list: FileMetadataService.findByOrg() in tenant detail     │
│                                                                      │
│  Security Hardening:                                                 │
│  ├─ SSRF: S3 URLs are internal (not user-supplied), SSRF-safe      │
│  ├─ CDN domain added to CSP imgSrc allowlist                       │
│  └─ Virus scan: ClamAV integration for user uploads                │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 24. NestJS Module Architecture

### File Structure

```
src/storage/
├── storage.module.ts                     # @Global module definition
├── constants.ts                          # STORAGE_DRIVER injection token
│
├── interfaces/
│   └── storage-driver.interface.ts       # StorageDriverInterface + types
│
├── drivers/
│   ├── local-storage.driver.ts           # Local filesystem (dev)
│   ├── s3-storage.driver.ts              # AWS S3 (production)
│   └── memory-storage.driver.ts          # In-memory (tests)
│
├── services/
│   ├── storage.service.ts                # High-level upload/download/delete
│   ├── file-metadata.service.ts          # Prisma CRUD for FileMetadata
│   ├── image-processing.service.ts       # sharp: avatar, logo, thumbnail
│   ├── virus-scan.service.ts             # ClamAV integration
│   ├── export-storage.service.ts         # DSAR/data/audit export helpers
│   ├── backup-storage.service.ts         # DB/Redis backup helpers
│   └── file-quota.service.ts             # Per-tenant quota enforcement
│
├── processors/
│   └── file-cleanup.processor.ts         # BullMQ expired file cleanup
│
├── pipes/
│   └── file-validation.pipe.ts           # MIME validation + SVG security
│
├── config/
│   └── multer.config.ts                  # Upload size/type limits per category
│
├── dto/
│   ├── upload-file.dto.ts                # Upload request validation
│   └── file-response.dto.ts             # API response shapes
│
└── controllers/
    └── file.controller.ts                # GET /files/:id/download
```

### Domain Events

```typescript
// Added to Background Job Infrastructure's typed event registry

export class FileUploadedEvent {
  static readonly event = 'file.uploaded' as const;
  constructor(
    public readonly fileId: string,
    public readonly organizationId: string | null,
    public readonly purpose: string,
    public readonly size: number,
    public readonly uploadedBy: string | null,
  ) {}
}

export class FileDeletedEvent {
  static readonly event = 'file.deleted' as const;
  constructor(
    public readonly fileId: string,
    public readonly organizationId: string | null,
    public readonly purpose: string,
    public readonly key: string,
  ) {}
}

// Added to EVENT_MAP:
// 'file.uploaded': FileUploadedEvent,
// 'file.deleted': FileDeletedEvent,
```

---

## 25. API Endpoints

```
FILE STORAGE ENDPOINTS:

USER UPLOADS (via Settings/Profile controller):
POST   /api/v1/me/avatar                    Upload user avatar (multipart, max 5MB)
DELETE /api/v1/me/avatar                    Remove user avatar

ORG UPLOADS (via Settings/Org controller):
POST   /api/v1/admin/settings/logo          Upload org logo (multipart, max 10MB)
DELETE /api/v1/admin/settings/logo          Remove org logo

FILE DOWNLOADS:
GET    /api/v1/files/:fileId/download       Get download URL (redirect to CDN/presigned)

FILE METADATA:
GET    /api/v1/admin/files                  List files for current org (ADMIN+)
GET    /api/v1/admin/files/usage            Get storage usage for current org

PLATFORM ADMIN:
GET    /api/v1/platform/files               List files across all tenants
GET    /api/v1/platform/files/usage         Get storage usage per tenant
GET    /api/v1/platform/files/:fileId       Get file metadata

STATIC FILE SERVING (local driver only):
GET    /uploads/assets/*                    express.static (dev only, CDN in prod)
GET    /uploads/exports/*                   express.static (dev only, presigned in prod)
```

---

## 26. Prometheus Metrics — Storage Observability

```typescript
// src/storage/metrics/storage.metrics.ts

import { Injectable, OnModuleInit } from '@nestjs/common';
import { Counter, Histogram, Gauge } from 'prom-client';

@Injectable()
export class StorageMetrics implements OnModuleInit {
  // Upload metrics
  uploadTotal: Counter;
  uploadDuration: Histogram;
  uploadSize: Histogram;

  // Download metrics
  downloadTotal: Counter;

  // Cleanup metrics
  cleanupFilesDeleted: Counter;

  // Virus scan metrics
  virusScanTotal: Counter;
  virusScanDuration: Histogram;
  virusDetectedTotal: Counter;

  // Quota metrics
  storageUsageBytes: Gauge;
  quotaExceededTotal: Counter;

  onModuleInit(): void {
    this.uploadTotal = new Counter({
      name: 'storage_upload_total',
      help: 'Total file uploads',
      labelNames: ['bucket', 'purpose', 'status'],
    });

    this.uploadDuration = new Histogram({
      name: 'storage_upload_duration_seconds',
      help: 'File upload duration (including processing)',
      labelNames: ['bucket', 'purpose'],
      buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    });

    this.uploadSize = new Histogram({
      name: 'storage_upload_size_bytes',
      help: 'Upload file size in bytes',
      labelNames: ['bucket', 'purpose'],
      buckets: [1024, 10240, 102400, 1048576, 5242880, 10485760, 52428800],
    });

    this.downloadTotal = new Counter({
      name: 'storage_download_total',
      help: 'Total file downloads / presigned URL generations',
      labelNames: ['bucket', 'method'],  // method: cdn_redirect | presigned
    });

    this.cleanupFilesDeleted = new Counter({
      name: 'storage_cleanup_files_deleted_total',
      help: 'Files deleted by cleanup job',
      labelNames: ['purpose'],
    });

    this.virusScanTotal = new Counter({
      name: 'storage_virus_scan_total',
      help: 'Total virus scans',
      labelNames: ['result'],  // clean | infected | error | skipped
    });

    this.virusScanDuration = new Histogram({
      name: 'storage_virus_scan_duration_seconds',
      help: 'Virus scan duration',
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2],
    });

    this.virusDetectedTotal = new Counter({
      name: 'storage_virus_detected_total',
      help: 'Files rejected for malware (alert on any increment)',
    });

    this.storageUsageBytes = new Gauge({
      name: 'storage_usage_bytes',
      help: 'Total storage usage per organization',
      labelNames: ['organization_id'],
    });

    this.quotaExceededTotal = new Counter({
      name: 'storage_quota_exceeded_total',
      help: 'Upload rejections due to quota exceeded',
      labelNames: ['organization_id', 'plan'],
    });
  }
}
```

```
METRIC CATALOG — 10 NEW METRICS:

Upload:
├─ storage_upload_total{bucket, purpose, status}   — counter, every upload (success/failed/quarantined)
├─ storage_upload_duration_seconds{bucket, purpose} — histogram, end-to-end upload latency
└─ storage_upload_size_bytes{bucket, purpose}      — histogram, file sizes

Download:
└─ storage_download_total{bucket, method}          — counter, CDN redirect vs presigned URL

Cleanup:
└─ storage_cleanup_files_deleted_total{purpose}    — counter, files cleaned per category

Virus Scanning:
├─ storage_virus_scan_total{result}                — counter, scan outcomes
├─ storage_virus_scan_duration_seconds             — histogram, ClamAV scan latency
└─ storage_virus_detected_total                    — counter, ALERT ON ANY INCREMENT

Quota:
├─ storage_usage_bytes{organization_id}            — gauge, per-org storage usage
└─ storage_quota_exceeded_total{organization_id}   — counter, rejected uploads

ALERTING RULES:
├─ storage_virus_detected_total increase > 0        → CRITICAL → PagerDuty
├─ storage_upload_duration_seconds p95 > 5s          → WARNING → Slack
├─ storage_cleanup_files_deleted_total 0 for 25h     → WARNING → Slack (cleanup job stuck)
└─ storage_usage_bytes / quota_limit > 0.9           → INFO → Slack (approaching quota)

GRAFANA DASHBOARD — "File Storage" (1 row, 8 panels):
├─ Upload rate (uploads/min by purpose)
├─ Upload latency (p50/p95/p99)
├─ Upload size distribution
├─ Storage usage by org (top 10)
├─ Virus scan outcomes (pie chart)
├─ Cleanup job activity
├─ Quota utilization (% used per org)
└─ Error rate (failed uploads + rejected files)
```

---

## 27. Security Considerations

```
FILE STORAGE SECURITY CHECKLIST:

1. UPLOAD SECURITY:
   ├─ ✅ MIME validation via magic bytes (file-type library), not Content-Type header
   ├─ ✅ SVG sanitization (reject <script>, onclick, javascript:, foreignObject)
   ├─ ✅ File size limits per upload category (enforced at multer + validation pipe)
   ├─ ✅ Virus scanning via ClamAV daemon (production)
   ├─ ✅ Image processing strips EXIF metadata (sharp default behavior)
   │  └─ Prevents GPS, camera model, editor version leakage
   ├─ ✅ Buffer-only processing (never written to disk as original)
   ├─ ✅ Rate limiting on upload endpoints (per tenant, from API Gateway)
   └─ ✅ Quota enforcement prevents storage abuse

2. STORAGE SECURITY:
   ├─ ✅ Encryption at rest: SSE-S3 for assets/exports, SSE-KMS for backups
   ├─ ✅ S3 buckets: block all public access
   ├─ ✅ Assets served via CloudFront OAI (not direct S3 public access)
   ├─ ✅ Exports: presigned URLs only (time-limited, single-use concept)
   ├─ ✅ Backups: IAM role access only (no presigned URLs, no user access)
   ├─ ✅ Tenant isolation: S3 key prefix tenants/{orgId}/
   └─ ✅ Versioning on backups bucket (prevent accidental overwrite)

3. DOWNLOAD SECURITY:
   ├─ ✅ Tenant isolation: file.organizationId === current org (enforced in controller)
   ├─ ✅ File status check: only ACTIVE files downloadable
   ├─ ✅ Expiry check: expired files return 404 (even if S3 object exists)
   ├─ ✅ Presigned URL expiry: 1h for exports (configurable)
   ├─ ✅ Content-Disposition: attachment for exports (force download, no inline render)
   └─ ✅ No path traversal: S3 keys constructed by server, never from user input

4. SSRF PROTECTION:
   ├─ ✅ S3 URLs are internal (constructed by server, not user-supplied)
   ├─ ✅ CDN URLs are whitelisted domain (cdn.example.com)
   ├─ ✅ No user-supplied URLs used for server-side fetches
   └─ ✅ Security Hardening plan (line 669): "Data export: S3 URL generation (internal)"

5. CONTENT SECURITY:
   ├─ ✅ Images re-encoded via sharp (neutralizes steganography, embedded payloads)
   ├─ ✅ SVGs sanitized before storage
   ├─ ✅ PDFs: stored as-is but served with Content-Disposition: attachment
   ├─ ✅ CSV/JSON: text-only, validated by consuming module
   ├─ ✅ X-Content-Type-Options: nosniff (from Security Hardening / helmet)
   └─ ✅ CDN serves with correct Content-Type (from S3 metadata)

6. SECRET MANAGEMENT:
   ├─ ✅ AWS credentials: IAM role in K8s (no static keys in production)
   ├─ ✅ Dev: AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY in .env (never committed)
   ├─ ✅ KMS key: managed by Terraform, rotation enabled
   └─ ✅ Bucket names: in ConfigMap (not secret, but not hardcoded)
```

---

## 28. Testing Strategy

```
TESTING PYRAMID:

UNIT TESTS (~35 tests):
├─ ImageProcessingService:
│  ├─ processAvatar: resize, crop, WebP output, dimensions correct
│  ├─ processLogo: raster resize, SVG passthrough, aspect ratio preserved
│  ├─ processAvatar: handles corrupt image buffer (throws)
│  └─ generateThumbnail: custom dimensions
│
├─ FileValidationPipe:
│  ├─ Rejects file exceeding size limit
│  ├─ Rejects file with mismatched MIME (JPEG header, .exe content)
│  ├─ Rejects SVG with embedded <script>
│  ├─ Rejects SVG with onclick handlers
│  ├─ Accepts valid JPEG, PNG, WebP, GIF
│  ├─ Accepts valid SVG without scripts
│  └─ Handles null file (no upload)
│
├─ FileQuotaService:
│  ├─ Allows upload within quota
│  ├─ Rejects upload exceeding per-file limit
│  ├─ Rejects upload exceeding total org storage
│  ├─ Different limits per plan tier
│  └─ Skips quota for system uploads (no orgId)
│
├─ MemoryStorageDriver:
│  ├─ Upload → exists → download → delete lifecycle
│  ├─ deleteMany batch operation
│  ├─ copy operation
│  └─ getMetadata for stored objects

INTEGRATION TESTS (~20 tests, use MemoryStorageDriver):
├─ StorageService:
│  ├─ Upload creates FileMetadata + calls driver
│  ├─ Upload with virus scan rejection → QUARANTINED status
│  ├─ getDownloadUrl for assets → CDN URL
│  ├─ getDownloadUrl for exports → presigned URL
│  ├─ deleteFile → driver.delete + soft-delete metadata
│  ├─ replaceFile → new upload + old delete (atomic)
│  └─ getStorageUsage aggregates correctly
│
├─ ExportStorageService:
│  ├─ storeDataExport → correct key prefix, expiry set
│  ├─ storeDsarExport → correct key, 7-day expiry
│  └─ storeAuditExport → correct format, 24h expiry
│
├─ FileCleanupProcessor:
│  ├─ Deletes files past expiresAt
│  ├─ Skips files not yet expired
│  ├─ Handles S3 delete failure gracefully
│  └─ Processes correct batch size

E2E TESTS (~10 tests, use local driver):
├─ POST /api/v1/me/avatar:
│  ├─ Uploads valid JPEG → returns avatarUrl
│  ├─ Rejects oversized file → 400
│  ├─ Rejects non-image file → 400
│  ├─ Replaces existing avatar → old file deleted
│  └─ Requires authentication → 401 without JWT
│
├─ POST /api/v1/admin/settings/logo:
│  ├─ Uploads valid PNG → returns logoUrl
│  ├─ Uploads valid SVG → returns logoUrl (no rasterization)
│  ├─ Requires OWNER/ADMIN role → 403 for MEMBER
│  └─ Tenant isolation → can't see other org's logo
│
├─ GET /api/v1/files/:id/download:
│  ├─ Valid fileId → 302 redirect
│  ├─ Other tenant's file → 403
│  └─ Expired file → 404

TEST HELPERS:
├─ MemoryStorageDriver: injected via STORAGE_DRIVER token in test module
├─ No AWS credentials needed for any test
├─ No ClamAV needed (CLAM_AV_ENABLED=false in test env)
└─ sharp: works in CI (prebuilt binary, no system deps)
```

---

## 29. Execution Order

### Phase 1 — Core Infrastructure (Week 1)

| Task | Description | Hours | Depends On |
|------|-------------|-------|------------|
| P1.1 | `StorageDriverInterface` + `STORAGE_DRIVER` token | 1h | — |
| P1.2 | `LocalStorageDriver` implementation | 2h | P1.1 |
| P1.3 | `S3StorageDriver` implementation | 4h | P1.1 |
| P1.4 | `MemoryStorageDriver` implementation | 1h | P1.1 |
| P1.5 | `FileMetadata` Prisma model + migration | 2h | — |
| P1.6 | `FileMetadataService` CRUD operations | 3h | P1.5 |
| P1.7 | `StorageService` (upload, download, delete, replace) | 4h | P1.2, P1.3, P1.6 |
| P1.8 | `StorageModule` with driver factory | 1h | P1.7 |
| P1.9 | RLS policy for `file_metadata` table | 1h | P1.5 |
| **Subtotal** | | **19h** | |

### Phase 2 — Validation & Processing (Week 1–2)

| Task | Description | Hours | Depends On |
|------|-------------|-------|------------|
| P2.1 | `FileValidationPipe` with `file-type` library | 3h | P1.8 |
| P2.2 | SVG security scanner (embedded script detection) | 2h | P2.1 |
| P2.3 | `ImageProcessingService` (avatar, logo, thumbnail) | 3h | — |
| P2.4 | `VirusScanService` + ClamAV integration | 3h | — |
| P2.5 | ClamAV Docker Compose service | 1h | P2.4 |
| P2.6 | `FileQuotaService` (per-plan limits) | 2h | P1.6 |
| P2.7 | `multer.config.ts` (upload categories) | 1h | — |
| **Subtotal** | | **15h** | |

### Phase 3 — Upload Endpoints (Week 2)

| Task | Description | Hours | Depends On |
|------|-------------|-------|------------|
| P3.1 | Avatar upload endpoint (refactor from Settings plan) | 3h | P2.1, P2.3 |
| P3.2 | Logo upload endpoint (new) | 3h | P2.1, P2.3 |
| P3.3 | `FileController` (download redirect endpoint) | 2h | P1.7 |
| P3.4 | `ExportStorageService` (DSAR, data, audit exports) | 3h | P1.7 |
| P3.5 | `BackupStorageService` (DB, Redis backups) | 2h | P1.7 |
| P3.6 | File metadata list endpoint (admin) | 2h | P1.6 |
| P3.7 | Storage usage endpoint | 1h | P2.6 |
| **Subtotal** | | **16h** | |

### Phase 4 — Infrastructure & Cleanup (Week 3)

| Task | Description | Hours | Depends On |
|------|-------------|-------|------------|
| P4.1 | `FileCleanupProcessor` (BullMQ worker) | 2h | P1.7 |
| P4.2 | Terraform: S3 buckets (3) + policies + lifecycle | 4h | — |
| P4.3 | Terraform: CloudFront distribution + OAI | 3h | P4.2 |
| P4.4 | Terraform: KMS key for backups | 1h | P4.2 |
| P4.5 | `StorageMetrics` (10 Prometheus metrics) | 2h | P1.7 |
| P4.6 | Domain events (file.uploaded, file.deleted) | 1h | P1.7 |
| P4.7 | express.static setup for local driver in dev | 1h | P1.2 |
| **Subtotal** | | **14h** | |

### Phase 5 — Frontend & Testing (Week 3–4)

| Task | Description | Hours | Depends On |
|------|-------------|-------|------------|
| P5.1 | `AvatarUpload` React component | 2h | P3.1 |
| P5.2 | `LogoUpload` React component | 2h | P3.2 |
| P5.3 | Unit tests (~35 tests) | 4h | P1–P4 |
| P5.4 | Integration tests (~20 tests) | 3h | P1–P4 |
| P5.5 | E2E tests (~10 tests) | 3h | P3 |
| P5.6 | Grafana dashboard: File Storage (1 row, 8 panels) | 2h | P4.5 |
| **Subtotal** | | **16h** | |

### Total Estimate

```
Phase 1: Core Infrastructure         19h
Phase 2: Validation & Processing     15h
Phase 3: Upload Endpoints            16h
Phase 4: Infrastructure & Cleanup    14h
Phase 5: Frontend & Testing          16h
───────────────────────────────────────
TOTAL:                                80h (~2 weeks, 1 developer)
```

### New Dependencies

| Package | Version | Purpose | Status |
|---------|---------|---------|--------|
| `@aws-sdk/client-s3` | `^3.600.x` | S3 operations (upload, delete, head, copy) | NEW |
| `@aws-sdk/s3-request-presigner` | `^3.600.x` | Presigned URL generation | NEW |
| `sharp` | `^0.33.x` | Image processing (resize, crop, format) | EXISTING (from Settings plan) |
| `file-type` | `^19.x` | Content-based MIME detection | NEW |
| `clamscan` | `^2.2.x` | ClamAV Node.js client | NEW |
| `multer` | `^1.4.x` | Multipart form-data parsing | EXISTING (via @nestjs/platform-express) |

### New Prisma Models: 1

```
FileMetadata (1 new model → total: 63 models)
├─ FilePurpose enum (10 values)
├─ FileStatus enum (6 values)
├─ 4 new indexes
└─ 1 new RLS policy (total: 35 tenant-scoped tables)
```

### New BullMQ Queue: 1

```
file-cleanup (total: 21 queues)
├─ Concurrency: 1
├─ Retries: 3
├─ Backoff: exponential, 60s delay
├─ Cron: 0 * * * * (hourly)
└─ Leader election: yes (single pod runs cleanup)
```

### New Cron Job: 1

```
file-cleanup-cron (total: 26+ cron jobs)
├─ Schedule: 0 * * * * (every hour)
├─ Leader: yes
└─ Batch: 100 files per run
```

### New Domain Events: 2

```
file.uploaded, file.deleted (total: 47+ events)
```

### New Prometheus Metrics: 10

```
Total metrics: ~120+ (110 existing + 10 new)
```
