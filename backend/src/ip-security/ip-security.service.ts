import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { Request } from "express";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import {
  withOrganizationTransaction,
  withTenantTransaction,
} from "../database/with-tenant-transaction";
import { ipMatchesCidr, normalizeCidr } from "./ip-range";

function requestIp(request: Request): string {
  const value = request.ip ?? request.socket.remoteAddress ?? "";
  return value.startsWith("::ffff:") ? value.slice(7) : value;
}

@Injectable()
export class IpSecurityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  listAllowlist() {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, (tx) =>
      tx.ipAllowlistEntry.findMany({
        where: { organizationId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 200,
        select: {
          id: true,
          cidr: true,
          label: true,
          createdAt: true,
          expiresAt: true,
          createdBy: true,
        },
      }),
    );
  }

  async addAllowlist(
    actorId: string,
    dto: { cidr: string; label?: string; expiresAt?: string },
  ) {
    const { organizationId } = requireTenantContext();
    const cidr = this.parseCidr(dto.cidr);
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && expiresAt <= new Date())
      throw new BadRequestException("Expiry must be in the future");
    return withTenantTransaction(this.prisma, async (tx) => {
      const entry = await tx.ipAllowlistEntry.create({
        data: {
          organizationId,
          cidr,
          label: dto.label?.trim() || null,
          createdBy: actorId,
          expiresAt,
        },
      });
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "security.ip_allowlist.added",
        category: "AUTHORIZATION",
        resourceType: "IpAllowlistEntry",
        resourceId: entry.id,
      });
      return entry;
    });
  }

  async removeAllowlist(actorId: string, id: string, currentIp: string) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const entry = await tx.ipAllowlistEntry.findFirst({
        where: { id, organizationId },
      });
      if (!entry) throw new NotFoundException("IP allowlist entry not found");
      if (ipMatchesCidr(currentIp, entry.cidr))
        throw new ConflictException(
          "You cannot remove the IP address used by this request",
        );
      const org = await tx.organization.findUnique({
        where: { id: organizationId },
        select: { settings: true },
      });
      const settings = org?.settings as Record<string, unknown> | undefined;
      const security = settings?.security as
        Record<string, unknown> | undefined;
      if (security?.ipAllowlistEnabled === true) {
        const activeCount = await tx.ipAllowlistEntry.count({
          where: {
            organizationId,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
        });
        const currentIsActive =
          !entry.expiresAt || entry.expiresAt > new Date();
        if (currentIsActive && activeCount <= 1)
          throw new ConflictException(
            "Add another allowed IP or disable the allowlist before removing the last active entry",
          );
      }
      await tx.ipAllowlistEntry.delete({ where: { id } });
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "security.ip_allowlist.removed",
        category: "AUTHORIZATION",
        resourceType: "IpAllowlistEntry",
        resourceId: id,
      });
      return { id, removed: true };
    });
  }

  async listTenantBlocklist() {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, (tx) =>
      tx.ipBlocklistEntry.findMany({
        where: {
          scope: "TENANT",
          organizationId,
          unblockedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        orderBy: { blockedAt: "desc" },
        take: 200,
      }),
    );
  }

  async addTenantBlock(
    actorId: string,
    dto: { cidr: string; reason?: string; expiresAt?: string },
    currentIp: string,
  ) {
    const { organizationId } = requireTenantContext();
    const cidr = this.parseCidr(dto.cidr);
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && expiresAt <= new Date())
      throw new BadRequestException("Expiry must be in the future");
    if (!expiresAt)
      throw new BadRequestException(
        "Tenant blocks must expire; use an approved platform process for permanent blocks",
      );
    if (expiresAt.getTime() > Date.now() + 30 * 24 * 60 * 60_000)
      throw new BadRequestException(
        "Tenant blocks may last no longer than 30 days",
      );
    if (ipMatchesCidr(currentIp, cidr))
      throw new ConflictException(
        "You cannot block the IP address used by this request",
      );
    const [network, prefixText] = cidr.split("/");
    const prefix = Number(prefixText);
    if (
      (network.includes(":") && prefix < 16) ||
      (!network.includes(":") && prefix < 8)
    )
      throw new BadRequestException("Tenant block CIDR is too broad");
    return withTenantTransaction(this.prisma, async (tx) => {
      const entry = await tx.ipBlocklistEntry.create({
        data: {
          cidr,
          scope: "TENANT",
          organizationId,
          reason: dto.reason?.trim() || "Manual tenant block",
          source: "MANUAL",
          severity: "TEMPORARY",
          blockedBy: actorId,
          expiresAt,
        },
      });
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "security.ip_blocklist.added",
        category: "AUTHORIZATION",
        resourceType: "IpBlocklistEntry",
        resourceId: entry.id,
      });
      return entry;
    });
  }

  async removeTenantBlock(actorId: string, id: string) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const changed = await tx.ipBlocklistEntry.updateMany({
        where: { id, organizationId, scope: "TENANT", unblockedAt: null },
        data: { unblockedAt: new Date(), unblockedBy: actorId },
      });
      if (changed.count !== 1)
        throw new NotFoundException("Active tenant block not found");
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "security.ip_blocklist.removed",
        category: "AUTHORIZATION",
        resourceType: "IpBlocklistEntry",
        resourceId: id,
      });
      return { id, removed: true };
    });
  }

  async assertOrganizationIpAllowed(
    organizationId: string,
    ip: string,
  ): Promise<void> {
    const state = await withOrganizationTransaction(
      this.prisma,
      organizationId,
      async (tx) => {
        const [org, entries] = await Promise.all([
          tx.organization.findUnique({
            where: { id: organizationId },
            select: { settings: true },
          }),
          tx.ipAllowlistEntry.findMany({
            where: {
              organizationId,
              OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
            },
            select: { cidr: true },
          }),
        ]);
        return { org, entries };
      },
    );
    const settings = state.org?.settings as Record<string, unknown> | undefined;
    const security = settings?.security as Record<string, unknown> | undefined;
    if (security?.ipAllowlistEnabled === true && state.entries.length > 0) {
      if (!ip || ip === "unknown")
        throw new ForbiddenException(
          "Request IP could not be established safely",
        );
      if (!state.entries.some((entry) => ipMatchesCidr(ip, entry.cidr)))
        throw new ForbiddenException("Request is not from an allowed network");
    }
  }

  async enforceRequest(request: Request): Promise<void> {
    const ip = requestIp(request);
    if (!ip)
      throw new ForbiddenException(
        "Request IP could not be established safely",
      );
    const context = request.user;
    const blocked = context
      ? await withOrganizationTransaction(
          this.prisma,
          context.organizationId,
          (tx) =>
            tx.ipBlocklistEntry.findMany({
              where: {
                unblockedAt: null,
                OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
                AND: [
                  {
                    OR: [
                      { scope: "GLOBAL" },
                      {
                        scope: "TENANT",
                        organizationId: context.organizationId,
                      },
                    ],
                  },
                ],
              },
              select: { cidr: true },
            }),
        )
      : await this.prisma.ipBlocklistEntry.findMany({
          where: {
            scope: "GLOBAL",
            unblockedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
          select: { cidr: true },
        });
    if (blocked.some((entry) => ipMatchesCidr(ip, entry.cidr)))
      throw new ForbiddenException(
        "Request is blocked by network security policy",
      );
    if (context)
      await this.assertOrganizationIpAllowed(context.organizationId, ip);
  }

  private parseCidr(value: string) {
    try {
      return normalizeCidr(value);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "CIDR is invalid",
      );
    }
  }
}
