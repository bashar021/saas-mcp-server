import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import { AuditService } from "../audit/audit.service";
import { applyPrivacyPolicy, parsePrivacyPath } from "./privacy-path";
import type { CreatePrivacyPolicyDto } from "./dto/create-privacy-policy.dto";
import { QuotaService } from "../quotas/quota.service";
import { DATA_CLASSIFICATION_CATALOG, isDataClassification } from "./classification-catalog";
import { MetricsService } from "../observability/metrics/metrics.service";

@Injectable()
export class PrivacyService {
  private readonly evaluations;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    metrics: MetricsService,
    @Optional() private readonly quotas?: QuotaService,
  ) {
    this.evaluations = metrics.createCounter({
      name: "mcp_privacy_policy_evaluations_total",
      help: "Privacy policy outcomes by direction and bounded result.",
      labelNames: ["direction", "outcome"],
    });
  }

  classifications() { return DATA_CLASSIFICATION_CATALOG; }

  list() {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, (tx) =>
      tx.privacyPolicy.findMany({
        where: { organizationId },
        select: {
          id: true,
          policyKey: true,
          version: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          _count: { select: { rules: true, allowedFields: true } },
        },
        orderBy: [{ policyKey: "asc" }, { version: "desc" }],
      }),
    );
  }

  createDraft(input: CreatePrivacyPolicyDto) {
    const { organizationId, userId } = requireTenantContext();
    const key = input.policyKey.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_.-]{0,79}$/.test(key)) {
      throw new BadRequestException("Policy key is invalid");
    }
    for (const rule of input.rules) parsePrivacyPath(rule.dataPath);
    if (input.rules.some((rule) => !isDataClassification(rule.classification))) {
      throw new BadRequestException("Privacy rule classification is unsupported");
    }
    for (const field of input.allowedFields) parsePrivacyPath(field.dataPath);

    return withTenantTransaction(this.prisma, async (tx) => {
      if (this.quotas && input.rules.length > 0) {
        await this.quotas.assertResourceCapacity(
          tx,
          organizationId,
          "max_privacy_rules",
          (client) => client.privacyRule.count({
            where: { organizationId, policy: { status: { in: ["DRAFT", "ACTIVE"] } } },
          }),
          input.rules.length,
        );
      }
      const latest = await tx.privacyPolicy.findFirst({
        where: { organizationId, policyKey: key },
        orderBy: { version: "desc" },
        select: { version: true },
      });
      const policy = await tx.privacyPolicy.create({
        data: {
          organizationId,
          policyKey: key,
          version: (latest?.version ?? 0) + 1,
          createdByUserId: userId,
        },
      });
      if (input.rules.length) {
        await tx.privacyRule.createMany({
          data: input.rules.map((rule) => ({
            organizationId,
            policyId: policy.id,
            direction: rule.direction,
            dataPath: rule.dataPath,
            classification: rule.classification.trim().toUpperCase(),
            action: rule.action,
            priority: rule.priority ?? 100,
          })),
        });
      }
      if (input.allowedFields.length) {
        await tx.privacyAllowedField.createMany({
          data: input.allowedFields.map((field) => ({
            organizationId,
            policyId: policy.id,
            direction: field.direction,
            dataPath: field.dataPath,
          })),
        });
      }
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "privacy.policy.created",
        category: "PRIVACY",
        severity: "MEDIUM",
        resourceType: "PrivacyPolicy",
        resourceId: policy.id,
        metadata: { version: policy.version },
      });
      return policy;
    });
  }

  activate(id: string) {
    const { organizationId, userId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const policy = await tx.privacyPolicy.findFirst({
        where: { id, organizationId, status: "DRAFT" },
        include: { rules: true, allowedFields: true },
      });
      if (!policy)
        throw new NotFoundException("Draft privacy policy not found");
      if (!policy.allowedFields.length) {
        throw new BadRequestException(
          "Policy needs at least one allowed field before activation",
        );
      }
      await tx.privacyPolicy.updateMany({
        where: {
          organizationId,
          policyKey: policy.policyKey,
          status: "ACTIVE",
        },
        data: { status: "ARCHIVED" },
      });
      const active = await tx.privacyPolicy.update({
        where: { id: policy.id },
        data: { status: "ACTIVE", activatedAt: new Date() },
        select: { id: true, policyKey: true, version: true, status: true },
      });
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "privacy.policy.activated",
        category: "PRIVACY",
        severity: "HIGH",
        resourceType: "PrivacyPolicy",
        resourceId: policy.id,
        metadata: { version: policy.version },
      });
      return active;
    });
  }

  async apply(
    policyKey: string,
    direction: "INPUT" | "OUTPUT",
    payload: unknown,
  ) {
    const { organizationId } = requireTenantContext();
    const policy = await withTenantTransaction(this.prisma, (tx) =>
      tx.privacyPolicy.findFirst({
        where: { organizationId, policyKey, status: "ACTIVE" },
        include: { rules: true, allowedFields: true },
      }),
    );
    if (!policy) throw new NotFoundException("Active privacy policy not found");
    return this.evaluate(
      payload,
      direction,
      policy.allowedFields
        .filter((field) => field.direction === direction)
        .map((field) => field.dataPath),
      policy.rules,
    );
  }

  async applyPublishedVersion(
    policyId: string,
    direction: "INPUT" | "OUTPUT",
    payload: unknown,
  ) {
    const { organizationId } = requireTenantContext();
    const policy = await withTenantTransaction(this.prisma, (tx) =>
      tx.privacyPolicy.findFirst({
        where: { id: policyId, organizationId, activatedAt: { not: null } },
        include: { rules: true, allowedFields: true },
      }),
    );
    if (!policy) {
      throw new NotFoundException("Published privacy policy version not found");
    }
    return this.evaluate(
      payload,
      direction,
      policy.allowedFields
        .filter((field) => field.direction === direction)
        .map((field) => field.dataPath),
      policy.rules,
    );
  }

  private evaluate(
    payload: unknown,
    direction: "INPUT" | "OUTPUT",
    allowedFields: string[],
    rules: Parameters<typeof applyPrivacyPolicy>[3],
  ) {
    try {
      const result = applyPrivacyPolicy(payload, direction, allowedFields, rules);
      this.evaluations.inc({ direction: direction.toLowerCase(), outcome: "allowed" });
      return result;
    } catch (error) {
      this.evaluations.inc({ direction: direction.toLowerCase(), outcome: "blocked" });
      throw error;
    }
  }
}
