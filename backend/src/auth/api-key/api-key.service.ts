import { randomBytes, createHash } from "node:crypto";
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../database/prisma.service";
import type { AuthenticatedUser } from "../interfaces/authenticated-user.interface";
import { loadEnvironment } from "../../config/environment";
import { AuthMetricsService } from "../auth-metrics.service";

const BASE62_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** Debounce window for `lastUsedAt` writes (AM plan section 7). */
const LAST_USED_DEBOUNCE_MS = 60 * 1000;
/** Prefix `ApiKeyService.verifyAndResolvePrincipal` uses for its pseudo
 * `sessionId` — there is no real `Session` row behind an API-key-authenticated
 * request, so any code reading `AuthenticatedUser.sessionId` to look up a
 * Session (e.g. `AuthController.me`, session-list/revoke endpoints) MUST
 * check this prefix first and skip that lookup, or a plain `Session.id`
 * UUID query will fail outright (caught live: `/auth/me` 500'd with "Error
 * creating UUID" the first time it was called via an API key). */
export const API_KEY_SESSION_ID_PREFIX = "api-key:";

export function isApiKeySessionId(sessionId: string): boolean {
  return sessionId.startsWith(API_KEY_SESSION_ID_PREFIX);
}

export interface CreatedApiKey {
  id: string;
  key: string;
  prefix: string;
  name: string;
}

/**
 * AM plan section 7: fully self-contained M2M authentication — no external
 * dependency, unlike OAuth/SAML. `keyHash` is SHA-256 (see schema.prisma
 * comment on ApiKey) deliberately, not argon2id.
 */
@Injectable()
export class ApiKeyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: AuthMetricsService,
  ) {}

  async create(
    organizationId: string,
    createdByUserId: string,
    name: string,
    permissions: string[],
    expiresAt?: Date,
    transaction?: Prisma.TransactionClient,
  ): Promise<CreatedApiKey> {
    const environment =
      loadEnvironment().NODE_ENV === "production" ? "live" : "dev";
    const raw = `mcp_${environment}_${this.generateBase62(32)}`;
    const keyHash = this.hash(raw);
    const prefix = raw.slice(-4);

    const client = transaction ?? this.prisma;
    const organization = await client.organization.findUnique({
      where: { id: organizationId },
      select: { settings: true },
    });
    const settings = organization?.settings && typeof organization.settings === "object" && !Array.isArray(organization.settings)
      ? organization.settings as Record<string, unknown>
      : {};
    const security = settings.security && typeof settings.security === "object" && !Array.isArray(settings.security)
      ? settings.security as Record<string, unknown>
      : {};
    const maxAgeDays = security.apiKeyMaxAgeDays;
    let effectiveExpiry = expiresAt;
    if (typeof maxAgeDays === "number" && Number.isInteger(maxAgeDays) && maxAgeDays >= 1 && maxAgeDays <= 365) {
      const policyExpiry = new Date(Date.now() + maxAgeDays * 24 * 60 * 60_000);
      effectiveExpiry = !expiresAt || expiresAt > policyExpiry ? policyExpiry : expiresAt;
    }
    const apiKey = await client.apiKey.create({
      data: {
        organizationId,
        createdByUserId,
        name,
        keyHash,
        keyPrefix: prefix,
        permissions,
        expiresAt: effectiveExpiry,
      },
    });

    // Returned exactly once — the plan's "CREATE -> ACTIVE" lifecycle:
    // only the hash is ever persisted, so there is no later way to recover it.
    return { id: apiKey.id, key: raw, prefix, name: apiKey.name };
  }

  list(organizationId: string, transaction?: Prisma.TransactionClient) {
    const client = transaction ?? this.prisma;
    return client.apiKey.findMany({
      where: { organizationId },
      select: {
        id: true,
        name: true,
        keyPrefix: true,
        permissions: true,
        expiresAt: true,
        revokedAt: true,
        lastUsedAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });
  }

  async update(
    organizationId: string,
    id: string,
    changes: { name?: string; permissions?: string[] },
    transaction?: Prisma.TransactionClient,
  ) {
    const client = transaction ?? this.prisma;
    const existing = await client.apiKey.findFirst({
      where: { id, organizationId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException("API key not found");
    return client.apiKey.update({
      where: { id: existing.id },
      data: changes,
      select: {
        id: true,
        name: true,
        keyPrefix: true,
        permissions: true,
        expiresAt: true,
        revokedAt: true,
        createdAt: true,
      },
    });
  }

  async revoke(
    organizationId: string,
    id: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = transaction ?? this.prisma;
    const apiKey = await client.apiKey.findFirst({
      where: { id, organizationId },
    });
    if (!apiKey) throw new NotFoundException("API key not found");
    if (apiKey.revokedAt) return;
    await client.apiKey.update({
      where: { id },
      data: { revokedAt: new Date() },
    });
  }

  /** Verifies a raw `mcp_*` key and resolves it to the same
   * AuthenticatedUser shape JWT verification produces, so downstream code
   * never needs to know which credential type authenticated the request. */
  async verifyAndResolvePrincipal(rawKey: string): Promise<AuthenticatedUser> {
    const keyHash = this.hash(rawKey);
    const apiKey = await this.prisma.apiKey.findUnique({
      where: { keyHash },
      include: { createdBy: true },
    });
    if (!apiKey) {
      this.metrics.apiKeyAuthTotal.inc({ status: "invalid" });
      throw new UnauthorizedException("Invalid API key");
    }
    if (apiKey.revokedAt) {
      this.metrics.apiKeyAuthTotal.inc({ status: "revoked" });
      throw new UnauthorizedException("API key revoked");
    }
    if (apiKey.expiresAt && apiKey.expiresAt < new Date()) {
      this.metrics.apiKeyAuthTotal.inc({ status: "expired" });
      throw new UnauthorizedException("API key expired");
    }
    if (apiKey.createdBy.status !== "ACTIVE") {
      this.metrics.apiKeyAuthTotal.inc({ status: "owner_inactive" });
      throw new ForbiddenException("Key owner's account is not active");
    }

    const membership = await this.prisma.membership.findFirst({
      where: {
        userId: apiKey.createdByUserId,
        organizationId: apiKey.organizationId,
        status: "ACTIVE",
      },
    });
    if (!membership) {
      this.metrics.apiKeyAuthTotal.inc({ status: "no_membership" });
      throw new ForbiddenException(
        "Key owner no longer belongs to this organization",
      );
    }
    this.metrics.apiKeyAuthTotal.inc({ status: "success" });

    if (
      !apiKey.lastUsedAt ||
      Date.now() - apiKey.lastUsedAt.getTime() > LAST_USED_DEBOUNCE_MS
    ) {
      // Fire-and-forget: a missed debounce window under race conditions is
      // harmless (display-only field), not worth blocking the request on.
      void this.prisma.apiKey
        .update({ where: { id: apiKey.id }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
    }

    return {
      userId: apiKey.createdByUserId,
      organizationId: apiKey.organizationId,
      role: membership.role,
      // Distinguishable from a real session UUID — nothing in Session owns
      // this id, so a downstream lookup by sessionId correctly finds nothing
      // rather than colliding with an unrelated session.
      sessionId: `${API_KEY_SESSION_ID_PREFIX}${apiKey.id}`,
      email: apiKey.createdBy.email,
      permissions: apiKey.permissions,
    };
  }

  private generateBase62(byteLength: number): string {
    const bytes = randomBytes(byteLength);
    let result = "";
    for (const byte of bytes) {
      result += BASE62_ALPHABET[byte % BASE62_ALPHABET.length];
    }
    return result;
  }

  private hash(raw: string): string {
    return createHash("sha256").update(raw).digest("hex");
  }
}
