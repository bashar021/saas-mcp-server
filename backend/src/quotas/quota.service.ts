import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma, QuotaReservation, QuotaReservationStatus } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import { EntitlementService } from "../catalog/entitlement.service";

const MAX_RESERVATION_MS = 60 * 60 * 1000;

export type QuotaPeriod = "minute" | "hour" | "day" | "month";

function startOfPeriod(now: Date, period: QuotaPeriod): Date {
  const date = new Date(now);
  date.setUTCSeconds(0, 0);
  if (period === "minute") return date;
  date.setUTCMinutes(0);
  if (period === "hour") return date;
  date.setUTCHours(0);
  if (period === "day") return date;
  date.setUTCDate(1);
  return date;
}

@Injectable()
export class QuotaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementService,
  ) {}

  async assertResourceCapacity(
    tx: Prisma.TransactionClient,
    organizationId: string,
    key: string,
    getCurrentUsage: (tx: Prisma.TransactionClient) => Promise<number>,
    addition = 1,
  ): Promise<void> {
    if (!Number.isSafeInteger(addition) || addition < 0) {
      throw new TypeError("Invalid quota usage");
    }
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${organizationId}:${key}`}, 0))::text`;
    const currentUsage = await getCurrentUsage(tx);
    if (!Number.isSafeInteger(currentUsage) || currentUsage < 0) {
      throw new TypeError("Invalid quota usage");
    }
    const limit = await this.entitlements.quotaLimitInTransaction(tx, organizationId, key);
    if (limit !== -1 && currentUsage + addition > limit) {
      throw new ForbiddenException({
        code: "QUOTA_EXCEEDED",
        quota: key,
        limit,
        usage: currentUsage,
      });
    }
  }

  async reserve(
    key: string,
    amount: number,
    idempotencyKey: string,
    options: { period?: QuotaPeriod; ttlMs?: number } = {},
  ): Promise<QuotaReservation> {
    const { organizationId } = requireTenantContext();
    const period = options.period ?? "month";
    const ttlMs = options.ttlMs ?? 5 * 60_000;
    if (!Number.isSafeInteger(amount) || amount < 1) {
      throw new TypeError("Reservation amount must be a positive integer");
    }
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      throw new TypeError("Invalid idempotency key");
    }
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > MAX_RESERVATION_MS) {
      throw new TypeError("Reservation TTL must be between one second and one hour");
    }
    const now = new Date();
    const periodStart = startOfPeriod(now, period);
    const result = await withTenantTransaction(this.prisma, async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${organizationId}:${key}:${periodStart.toISOString()}`}, 0))::text`;
      const prior = await tx.quotaReservation.findUnique({
        where: { organizationId_idempotencyKey: { organizationId, idempotencyKey } },
      });
      if (prior) {
        if (prior.quotaKey !== key || prior.amount !== BigInt(amount) || prior.periodStart.getTime() !== periodStart.getTime()) {
          throw new ConflictException("Idempotency key was already used for another quota reservation");
        }
        return prior;
      }

      const usage = await tx.quotaUsage.upsert({
        where: { organizationId_quotaKey_periodStart: { organizationId, quotaKey: key, periodStart } },
        create: { organizationId, quotaKey: key, periodStart },
        update: {},
      });
      await this.expirePendingReservations(tx, organizationId, now, key);
      const limit = await this.entitlements.quotaLimitInTransaction(tx, organizationId, key);
      const current = await tx.quotaUsage.findUniqueOrThrow({ where: { id: usage.id } });
      const requested = BigInt(amount);
      if (limit !== -1 && current.used + current.reserved + requested > BigInt(limit)) {
        throw new ForbiddenException({
          code: "QUOTA_EXCEEDED",
          quota: key,
          limit,
          usage: Number(current.used + current.reserved),
        });
      }
      const reservation = await tx.quotaReservation.create({
        data: {
          organizationId,
          quotaKey: key,
          idempotencyKey,
          amount: requested,
          periodStart,
          expiresAt: new Date(now.getTime() + ttlMs),
        },
      });
      await tx.quotaUsage.update({ where: { id: current.id }, data: { reserved: { increment: requested } } });
      return reservation;
    });
    return result;
  }

  commit(idempotencyKey: string): Promise<QuotaReservation> {
    return this.transitionReservation(idempotencyKey, "COMMITTED");
  }

  release(idempotencyKey: string): Promise<QuotaReservation> {
    return this.transitionReservation(idempotencyKey, "RELEASED");
  }

  async listCurrentUsage() {
    const { organizationId } = requireTenantContext();
    const [entitlements, usage] = await Promise.all([
      this.entitlements.resolveCurrent(),
      withTenantTransaction(this.prisma, async (tx) => {
        await this.expirePendingReservations(tx, organizationId, new Date());
        return tx.quotaUsage.findMany({
          where: { organizationId, periodStart: { gte: startOfPeriod(new Date(), "month") } },
          select: { quotaKey: true, periodStart: true, used: true, reserved: true },
          orderBy: [{ periodStart: "desc" }, { quotaKey: "asc" }],
        });
      }),
    ]);
    const current = new Map(usage.map((item) => [item.quotaKey, item]));
    return Object.entries(entitlements.quota).map(([key, rawLimit]) => {
      const limit = Number(rawLimit);
      const row = current.get(key);
      const used = Number(row?.used ?? 0n);
      const reserved = Number(row?.reserved ?? 0n);
      return {
        key,
        limit,
        used,
        reserved,
        remaining: limit === -1 ? -1 : Math.max(0, limit - used - reserved),
      };
    });
  }

  private async transitionReservation(
    idempotencyKey: string,
    target: Extract<QuotaReservationStatus, "COMMITTED" | "RELEASED">,
  ): Promise<QuotaReservation> {
    const { organizationId } = requireTenantContext();
    const result = await withTenantTransaction(this.prisma, async (tx) => {
      const reservation = await tx.quotaReservation.findUnique({
        where: { organizationId_idempotencyKey: { organizationId, idempotencyKey } },
      });
      if (!reservation) throw new NotFoundException("Quota reservation not found");
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${organizationId}:${reservation.quotaKey}:${reservation.periodStart.toISOString()}`}, 0))::text`;
      const current = await tx.quotaReservation.findUniqueOrThrow({ where: { id: reservation.id } });
      if (target === "COMMITTED" && current.status === "COMMITTED") return current;
      if (target === "RELEASED" && (current.status === "RELEASED" || current.status === "EXPIRED")) return current;
      if (current.status !== "PENDING") throw new ConflictException("Quota reservation is no longer pending");
      const usage = await tx.quotaUsage.findUniqueOrThrow({
        where: { organizationId_quotaKey_periodStart: {
          organizationId,
          quotaKey: current.quotaKey,
          periodStart: current.periodStart,
        } },
      });
      if (current.expiresAt <= new Date()) {
        await tx.quotaReservation.update({ where: { id: current.id }, data: { status: "EXPIRED" } });
        await tx.quotaUsage.update({ where: { id: usage.id }, data: { reserved: { decrement: current.amount } } });
        return tx.quotaReservation.findUniqueOrThrow({ where: { id: current.id } });
      }
      const committed = target === "COMMITTED";
      await tx.quotaUsage.update({
        where: { id: usage.id },
        data: {
          reserved: { decrement: current.amount },
          ...(committed ? { used: { increment: current.amount } } : {}),
        },
      });
      return tx.quotaReservation.update({ where: { id: current.id }, data: { status: target } });
    });
    if (target === "COMMITTED" && result.status === "EXPIRED") {
      throw new ConflictException("Quota reservation expired");
    }
    return result;
  }

  /** Expire stale holds under the same per-quota advisory lock used by reserve/commit/release. */
  private async expirePendingReservations(
    tx: Prisma.TransactionClient,
    organizationId: string,
    now: Date,
    onlyQuotaKey?: string,
  ): Promise<void> {
    const groups = await tx.quotaReservation.findMany({
      where: {
        organizationId,
        status: "PENDING",
        expiresAt: { lte: now },
        ...(onlyQuotaKey ? { quotaKey: onlyQuotaKey } : {}),
      },
      distinct: ["quotaKey", "periodStart"],
      select: { quotaKey: true, periodStart: true },
      orderBy: [{ quotaKey: "asc" }, { periodStart: "asc" }],
    });

    for (const group of groups) {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${organizationId}:${group.quotaKey}:${group.periodStart.toISOString()}`}, 0))::text`;
      const expired = await tx.quotaReservation.findMany({
        where: {
          organizationId,
          quotaKey: group.quotaKey,
          periodStart: group.periodStart,
          status: "PENDING",
          expiresAt: { lte: now },
        },
        select: { id: true, amount: true },
      });
      if (!expired.length) continue;

      const ids = expired.map((item) => item.id);
      const changed = await tx.quotaReservation.updateMany({
        where: { id: { in: ids }, status: "PENDING" },
        data: { status: "EXPIRED" },
      });
      if (changed.count !== expired.length) {
        throw new Error("Quota reservation expiration changed while locked");
      }
      const amount = expired.reduce((sum, item) => sum + item.amount, 0n);
      const usage = await tx.quotaUsage.updateMany({
        where: {
          organizationId,
          quotaKey: group.quotaKey,
          periodStart: group.periodStart,
        },
        data: { reserved: { decrement: amount } },
      });
      if (usage.count !== 1) {
        throw new Error("Quota usage row is missing for expired reservations");
      }
    }
  }
}
