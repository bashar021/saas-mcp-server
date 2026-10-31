import {
  BadRequestException,
  ConflictException,
  Injectable,
} from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import { ONBOARDING_STEPS, type OnboardingStep } from "./onboarding.dto";

@Injectable()
export class OnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  getState() {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const state = await tx.onboardingState.upsert({
        where: { organizationId },
        create: { organizationId },
        update: {},
      });
      return {
        organizationId,
        completedSteps: state.completedSteps,
        nextStep:
          ONBOARDING_STEPS.find(
            (step) => !state.completedSteps.includes(step),
          ) ?? null,
        completedAt: state.completedAt,
        skippedAt: state.skippedAt,
        version: state.version,
      };
    });
  }

  async completeStep(
    actorId: string,
    step: OnboardingStep,
    expectedVersion: number,
  ) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const state = await tx.onboardingState.upsert({
        where: { organizationId },
        create: { organizationId },
        update: {},
      });
      if (state.version !== expectedVersion)
        throw new ConflictException(
          "Onboarding progress changed; reload and retry",
        );
      if (!state.completedSteps.includes(step)) {
        const next = ONBOARDING_STEPS.find(
          (item) => !state.completedSteps.includes(item),
        );
        if (step !== next)
          throw new ConflictException("Complete onboarding steps in order");
        await this.verifyStep(tx, organizationId, step);
      }
      const completedSteps = state.completedSteps.includes(step)
        ? state.completedSteps
        : [...state.completedSteps, step];
      const completedAt =
        completedSteps.length === ONBOARDING_STEPS.length ? new Date() : null;
      const changed = await tx.onboardingState.updateMany({
        where: { organizationId, version: expectedVersion },
        data: {
          completedSteps,
          completedAt,
          skippedAt: null,
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1)
        throw new ConflictException(
          "Onboarding progress changed; reload and retry",
        );
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "onboarding.step.completed",
        category: "ORGANIZATION",
        resourceType: "OnboardingState",
        resourceId: state.id,
        metadata: { version: expectedVersion + 1 },
      });
      return {
        organizationId,
        completedSteps,
        nextStep:
          ONBOARDING_STEPS.find((item) => !completedSteps.includes(item)) ??
          null,
        completedAt,
        skippedAt: null,
        version: expectedVersion + 1,
      };
    });
  }

  async skip(actorId: string, expectedVersion: number) {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const state = await tx.onboardingState.upsert({
        where: { organizationId },
        create: { organizationId },
        update: {},
      });
      if (state.version !== expectedVersion)
        throw new ConflictException(
          "Onboarding progress changed; reload and retry",
        );
      const skippedAt = new Date();
      const changed = await tx.onboardingState.updateMany({
        where: { organizationId, version: expectedVersion },
        data: { skippedAt, version: { increment: 1 } },
      });
      if (changed.count !== 1)
        throw new ConflictException(
          "Onboarding progress changed; reload and retry",
        );
      await this.audit.recordInTransaction(tx, {
        actorId,
        actorType: "user",
        eventType: "onboarding.skipped",
        category: "ORGANIZATION",
        resourceType: "OnboardingState",
        resourceId: state.id,
        metadata: { version: expectedVersion + 1 },
      });
      return {
        organizationId,
        completedSteps: state.completedSteps,
        skippedAt,
        version: expectedVersion + 1,
      };
    });
  }

  private async verifyStep(
    tx: Prisma.TransactionClient,
    organizationId: string,
    step: OnboardingStep,
  ): Promise<void> {
    if (step === "organization") {
      const org = await tx.organization.findUnique({
        where: { id: organizationId },
        select: { name: true, slug: true },
      });
      if (!org?.name.trim() || !org.slug.trim())
        throw new BadRequestException(
          "Complete the organization name and slug first",
        );
    } else if (step === "team") {
      const count = await tx.membership.count({
        where: { organizationId, status: "ACTIVE" },
      });
      if (count < 2)
        throw new BadRequestException(
          "Invite or add at least one teammate first, or skip onboarding",
        );
    } else if (step === "tool") {
      const count = await tx.tool.count({
        where: { organizationId, status: { not: "ARCHIVED" } },
      });
      if (!count)
        throw new BadRequestException(
          "Create a tool before completing this step",
        );
    } else if (step === "backend") {
      const count = await tx.backendService.count({
        where: { organizationId, status: "ACTIVE" },
      });
      if (!count)
        throw new BadRequestException(
          "Connect an active backend before completing this step",
        );
    } else if (step === "plan") {
      const org = await tx.organization.findUnique({
        where: { id: organizationId },
        select: { plan: true, status: true },
      });
      if (!org || org.status !== "ACTIVE")
        throw new BadRequestException("Organization is not active");
      if (org.plan !== "FREE") {
        const subscription = await tx.subscription.findFirst({
          where: {
            organizationId,
            status: { in: ["TRIALING", "ACTIVE", "PAST_DUE", "PAUSED"] },
          },
          include: { product: { select: { orgPlan: true } } },
          orderBy: [{ providerEventCreatedAt: "desc" }, { updatedAt: "desc" }],
        });
        if (!subscription || subscription.product.orgPlan !== org.plan) {
          throw new BadRequestException(
            "A matching active subscription has not been verified yet",
          );
        }
      }
    }
  }
}
