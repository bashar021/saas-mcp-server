import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import {
  OrganizationStatus,
  MembershipStatus,
  type OutboxEvent,
} from "@prisma/client";
import { Job, Queue, Worker, type RedisOptions } from "bullmq";
import type Redis from "ioredis";
import { loadEnvironment } from "../config/environment";
import { PrismaService } from "../database/prisma.service";
import { runWithTenant } from "../database/tenant-context.store";
import { REDIS_QUEUE_CONNECTION, OUTBOX_QUEUE } from "../redis/redis.constants";
import { JobHandlerRegistry } from "./job-handler.registry";

const CONSUMER = "mcp-outbox-v1";
const MAX_ATTEMPTS = 8;
const LEASE_MS = 120_000;

@Injectable()
export class BackgroundJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackgroundJobsService.name);
  private queue?: Queue;
  private worker?: Worker;
  private poller?: NodeJS.Timeout;
  private dispatching = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly handlers: JobHandlerRegistry,
    @Inject(REDIS_QUEUE_CONNECTION) private readonly connection: Redis | null,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!loadEnvironment().JOBS_ENABLED) return;
    if (!this.connection)
      throw new Error("Jobs enabled without Redis connection");
    this.queue = new Queue(OUTBOX_QUEUE, {
      connection: this.connection as unknown as RedisOptions,
      defaultJobOptions: {
        attempts: MAX_ATTEMPTS,
        backoff: { type: "exponential", delay: 1_000 },
        removeOnComplete: { age: 7 * 24 * 60 * 60, count: 10_000 },
        removeOnFail: false,
      },
    });
    this.worker = new Worker(OUTBOX_QUEUE, (job) => this.consume(job), {
      connection: this.connection as unknown as RedisOptions,
      concurrency: 8,
      limiter: { max: 100, duration: 1_000 },
    });
    this.worker.on("failed", (job, error) => {
      this.logger.error(
        `Outbox job failed (${job?.id ?? "unknown"}): ${error.name}`,
      );
      if (job && (job.attemptsMade ?? 0) >= MAX_ATTEMPTS) {
        void this.markDead(String(job.data.outboxId), "retry_exhausted");
      }
    });
    await this.queue.waitUntilReady();
    await this.worker.waitUntilReady();
    await this.dispatchPending();
    this.poller = setInterval(() => void this.dispatchPending(), 1_000);
    this.poller.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.poller) clearInterval(this.poller);
    await this.worker?.close();
    await this.queue?.close();
  }

  private async dispatchPending(): Promise<void> {
    if (this.dispatching || !this.queue) return;
    this.dispatching = true;
    try {
      const events = await this.prisma.outboxEvent.findMany({
        where: {
          OR: [
            { status: "PENDING", availableAt: { lte: new Date() } },
            {
              status: "ENQUEUED",
              enqueuedAt: { lt: new Date(Date.now() - 5 * 60_000) },
            },
          ],
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 100,
      });
      for (const event of events) {
        if (!this.handlers.get(event.eventType)) continue;
        try {
          if (event.status === "ENQUEUED") {
            const prior = await this.queue.getJob(event.id);
            if (prior) {
              const priorState = await prior.getState();
              if (
                [
                  "waiting",
                  "active",
                  "delayed",
                  "paused",
                  "waiting-children",
                ].includes(priorState)
              ) {
                continue;
              }
              await prior.remove();
            }
          }
          await this.queue.add(
            "dispatch",
            { outboxId: event.id },
            { jobId: event.id },
          );
          await this.prisma.outboxEvent.updateMany({
            where: { id: event.id, status: { in: ["PENDING", "ENQUEUED"] } },
            data: { status: "ENQUEUED", enqueuedAt: new Date() },
          });
        } catch {
          const accepted = await this.queue.getJob(event.id).catch(() => null);
          if (accepted) {
            await this.prisma.outboxEvent.updateMany({
              where: { id: event.id, status: "PENDING" },
              data: { status: "ENQUEUED", enqueuedAt: new Date() },
            });
            continue;
          }
          const attempts = event.attempts + 1;
          await this.prisma.outboxEvent.updateMany({
            where: { id: event.id, status: "PENDING" },
            data: {
              attempts,
              status: attempts >= MAX_ATTEMPTS ? "DEAD" : "PENDING",
              availableAt: new Date(
                Date.now() + Math.min(60_000, 1_000 * 2 ** attempts),
              ),
              lastErrorCode: "queue_unavailable",
            },
          });
          if (attempts >= MAX_ATTEMPTS) {
            this.logger.error(`Outbox event moved to dead letter: ${event.id}`);
          }
        }
      }
    } catch (error) {
      this.logger.warn(
        `Outbox polling failed: ${error instanceof Error ? error.name : "unknown"}`,
      );
    } finally {
      this.dispatching = false;
    }
  }

  private async consume(job: Job<{ outboxId: string }>): Promise<void> {
    const event = await this.prisma.outboxEvent.findUnique({
      where: { id: job.data.outboxId },
    });
    if (!event || event.status === "COMPLETE" || event.status === "DEAD")
      return;
    const handler = this.handlers.get(event.eventType);
    if (!handler) throw new Error("No handler registered for outbox event");
    const receipt = await this.claim(event);
    if (receipt === "complete") return;
    try {
      await this.withVerifiedContext(event, () => handler(event));
      await this.prisma.$transaction(async (tx) => {
        await tx.jobReceipt.update({
          where: {
            outboxEventId_consumer: {
              outboxEventId: event.id,
              consumer: CONSUMER,
            },
          },
          data: { status: "COMPLETE", completedAt: new Date() },
        });
        await tx.outboxEvent.update({
          where: { id: event.id },
          data: {
            status: "COMPLETE",
            completedAt: new Date(),
            lastErrorCode: null,
          },
        });
      });
    } catch (error) {
      await this.prisma.jobReceipt.updateMany({
        where: { outboxEventId: event.id, consumer: CONSUMER },
        data: { status: "FAILED", leaseExpiresAt: new Date() },
      });
      throw error;
    }
  }

  private async claim(event: OutboxEvent): Promise<"claimed" | "complete"> {
    const where = {
      outboxEventId_consumer: { outboxEventId: event.id, consumer: CONSUMER },
    };
    const current = await this.prisma.jobReceipt.findUnique({ where });
    if (current?.status === "COMPLETE") return "complete";
    if (
      current &&
      current.status === "PROCESSING" &&
      current.leaseExpiresAt > new Date()
    ) {
      throw new Error("job_already_claimed");
    }
    const leaseExpiresAt = new Date(Date.now() + LEASE_MS);
    if (current) {
      await this.prisma.jobReceipt.update({
        where,
        data: {
          status: "PROCESSING",
          attempts: { increment: 1 },
          leaseExpiresAt,
        },
      });
    } else {
      await this.prisma.jobReceipt.create({
        data: { outboxEventId: event.id, consumer: CONSUMER, leaseExpiresAt },
      });
    }
    return "claimed";
  }

  private async withVerifiedContext<T>(
    event: OutboxEvent,
    work: () => Promise<T>,
  ): Promise<T> {
    if (!event.organizationId) return work();
    const organization = await this.prisma.organization.findUnique({
      where: { id: event.organizationId },
      select: { id: true, slug: true, plan: true, status: true },
    });
    const isProvisioning =
      event.eventType === "tenant.provision" &&
      organization?.status === OrganizationStatus.PENDING_SETUP;
    if (
      !organization ||
      (organization.status !== OrganizationStatus.ACTIVE && !isProvisioning)
    ) {
      throw new Error("job_tenant_inactive");
    }
    if (!event.actorUserId) {
      return runWithTenant(
        {
          organizationId: organization.id,
          orgSlug: organization.slug,
          orgPlan: organization.plan,
          orgStatus: organization.status,
          userId: "",
          role: "SYSTEM",
          resolvedVia: "job",
          resolvedAt: Date.now(),
          correlationId: event.id,
        },
        work,
      );
    }
    const membership = await this.prisma.membership.findFirst({
      where: {
        organizationId: organization.id,
        userId: event.actorUserId,
        status: MembershipStatus.ACTIVE,
      },
      select: { userId: true, role: true },
    });
    if (!membership) throw new Error("job_actor_not_member");
    return runWithTenant(
      {
        organizationId: organization.id,
        orgSlug: organization.slug,
        orgPlan: organization.plan,
        orgStatus: organization.status,
        userId: membership.userId,
        role: membership.role,
        resolvedVia: "job",
        resolvedAt: Date.now(),
        correlationId: event.id,
      },
      work,
    );
  }

  private markDead(id: string, reason: string): Promise<unknown> {
    return this.prisma.$transaction(async (tx) => {
      const event = await tx.outboxEvent.findUnique({ where: { id } });
      if (!event || event.status === "COMPLETE") return;
      await tx.outboxEvent.update({ where: { id }, data: { status: "DEAD", lastErrorCode: reason } });
      if (event.eventType === "billing.stripe.event") {
        const payload = event.payload as { stripeEventId?: unknown };
        if (typeof payload.stripeEventId === "string") {
          await tx.stripeEvent.updateMany({ where: { id: payload.stripeEventId }, data: { status: "DEAD", lastErrorCode: reason } });
        }
      }
    });
  }
}
