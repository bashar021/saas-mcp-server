import {
  BadRequestException,
  ForbiddenException,
  BadGatewayException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type { MembershipRole, Prisma } from "@prisma/client";
import type { CreateToolDto } from "./dto/create-tool.dto";
import type { CreateToolVersionDto } from "./dto/create-tool-version.dto";
import { PrismaService } from "../database/prisma.service";
import { requireTenantContext } from "../database/tenant-context.store";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import { AuditService } from "../audit/audit.service";
import { validateSchemaDefinition } from "./json-schema";
import { validateJson } from "./json-schema";
import { renderBackendRequest, renderToolResponse } from "./tool-mapping";
import { SafeHttpExecutorService } from "../backend-services/safe-http-executor.service";
import { PrivacyService } from "../privacy/privacy.service";
import { hasRolePermission } from "../rbac/permissions";
import { QuotaService } from "../quotas/quota.service";

function validateMapping(mapping: Record<string, unknown>): void {
  const serialized = JSON.stringify(mapping);
  if (!serialized || Buffer.byteLength(serialized, "utf8") > 65536) {
    throw new BadRequestException("Tool mapping exceeds the 64 KiB limit");
  }
  if (Object.hasOwn(mapping, "url") || Object.hasOwn(mapping, "headers")) {
    throw new BadRequestException(
      "Tool mappings cannot choose URLs or headers",
    );
  }
  if (Object.hasOwn(mapping, "path")) {
    const path = mapping.path;
    if (
      typeof path !== "string" ||
      !path.startsWith("/") ||
      path.startsWith("//") ||
      path.includes("..") ||
      /%2e|%2f|%5c/i.test(path)
    ) {
      throw new BadRequestException("Tool request path mapping is invalid");
    }
  }
}

function validateVersion(input: CreateToolVersionDto): void {
  validateSchemaDefinition(input.inputSchema);
  validateSchemaDefinition(input.outputSchema);
  validateMapping(input.requestMapping);
  validateMapping(input.responseMapping);
}

function jsonObject(value: Record<string, unknown>): Prisma.InputJsonObject {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;
}

function normalizeToolName(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

@Injectable()
export class ToolService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly executor: SafeHttpExecutorService,
    private readonly privacy: PrivacyService,
    @Optional() private readonly quotas?: QuotaService,
  ) {}

  list() {
    const { organizationId } = requireTenantContext();
    return withTenantTransaction(this.prisma, (tx) =>
      tx.tool.findMany({
        where: { organizationId },
        select: {
          id: true,
          name: true,
          normalizedName: true,
          description: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          _count: { select: { versions: true, publications: true } },
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
    );
  }

  listPublished() {
    const { organizationId, role, resolvedVia, permissions } =
      requireTenantContext();
    if (
      role === "SYSTEM" ||
      !hasRolePermission(role, "tool:execute") ||
      (resolvedVia === "api_key" && !permissions?.includes("tool:execute"))
    ) {
      return Promise.resolve([]);
    }
    return withTenantTransaction(this.prisma, (tx) =>
      tx.tool.findMany({
        where: {
          organizationId,
          status: "DRAFT",
          publications: { some: { status: "ACTIVE" } },
          accessPolicies: { some: { role, canExecute: true } },
        },
        select: {
          id: true,
          name: true,
          normalizedName: true,
          description: true,
          publications: {
            where: { status: "ACTIVE" },
            take: 1,
            select: {
              version: {
                select: {
                  version: true,
                  inputSchema: true,
                },
              },
            },
          },
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
    );
  }

  create(input: CreateToolDto) {
    validateVersion(input);
    const { organizationId, userId } = requireTenantContext();
    const normalizedName = normalizeToolName(input.name);
    if (!normalizedName) throw new BadRequestException("Tool name is invalid");
    return withTenantTransaction(this.prisma, async (tx) => {
      if (this.quotas) {
        await this.quotas.assertResourceCapacity(
          tx,
          organizationId,
          "max_tools",
          (client) => client.tool.count({ where: { organizationId } }),
        );
      }
      const backend = await tx.backendService.findFirst({
        where: {
          id: input.backendServiceId,
          organizationId,
          status: "ACTIVE",
        },
        select: { id: true },
      });
      if (!backend)
        throw new NotFoundException("Active backend service not found");
      if (
        input.privacyPolicyKey &&
        !(await tx.privacyPolicy.findFirst({
          where: {
            organizationId,
            policyKey: input.privacyPolicyKey,
            status: "ACTIVE",
          },
          select: { id: true },
        }))
      ) {
        throw new BadRequestException("Active privacy policy not found");
      }
      const tool = await tx.tool.create({
        data: {
          organizationId,
          backendServiceId: backend.id,
          createdByUserId: userId,
          name: input.name.trim(),
          normalizedName,
          description: input.description.trim(),
          versions: {
            create: {
              version: 1,
              inputSchema: jsonObject(input.inputSchema),
              outputSchema: jsonObject(input.outputSchema),
              requestMapping: jsonObject(input.requestMapping),
              responseMapping: jsonObject(input.responseMapping),
              privacyPolicyKey: input.privacyPolicyKey,
              createdByUserId: userId,
            },
          },
          accessPolicies: {
            create: [
              { role: "OWNER", canExecute: true },
              { role: "ADMIN", canExecute: true },
              { role: "MEMBER", canExecute: true },
              { role: "VIEWER", canExecute: false },
            ],
          },
        },
        select: { id: true, name: true, normalizedName: true, status: true },
      });
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "tool.created",
        category: "TOOL",
        severity: "MEDIUM",
        resourceType: "Tool",
        resourceId: tool.id,
        metadata: { version: 1 },
      });
      return tool;
    });
  }

  createVersion(toolId: string, input: CreateToolVersionDto) {
    validateVersion(input);
    const { organizationId, userId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      await this.lockToolLifecycle(tx, organizationId, toolId);
      const tool = await tx.tool.findFirst({
        where: { id: toolId, organizationId, status: "DRAFT" },
        select: { id: true },
      });
      if (!tool) throw new NotFoundException("Draft tool not found");
      if (this.quotas) {
        await this.quotas.assertResourceCapacity(
          tx,
          organizationId,
          "max_tool_versions_per_tool",
          (client) => client.toolVersion.count({ where: { organizationId, toolId } }),
        );
      }
      if (
        input.privacyPolicyKey &&
        !(await tx.privacyPolicy.findFirst({
          where: {
            organizationId,
            policyKey: input.privacyPolicyKey,
            status: "ACTIVE",
          },
          select: { id: true },
        }))
      ) {
        throw new BadRequestException("Active privacy policy not found");
      }
      const latest = await tx.toolVersion.findFirst({
        where: { organizationId, toolId },
        orderBy: { version: "desc" },
        select: { version: true },
      });
      const version = await tx.toolVersion.create({
        data: {
          organizationId,
          toolId,
          version: (latest?.version ?? 0) + 1,
          inputSchema: jsonObject(input.inputSchema),
          outputSchema: jsonObject(input.outputSchema),
          requestMapping: jsonObject(input.requestMapping),
          responseMapping: jsonObject(input.responseMapping),
          privacyPolicyKey: input.privacyPolicyKey,
          createdByUserId: userId,
        },
      });
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "tool.version.created",
        category: "TOOL",
        severity: "LOW",
        resourceType: "ToolVersion",
        resourceId: version.id,
        metadata: { version: version.version },
      });
      return version;
    });
  }

  publish(toolId: string) {
    const { organizationId, userId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      await this.lockToolLifecycle(tx, organizationId, toolId);
      const tool = await tx.tool.findFirst({
        where: { id: toolId, organizationId, status: "DRAFT" },
        include: {
          backendService: true,
          versions: { orderBy: { version: "desc" }, take: 1 },
          accessPolicies: true,
          publications: { where: { status: "ACTIVE" }, take: 1 },
        },
      });
      const version = tool?.versions[0];
      if (!tool || !version)
        throw new NotFoundException("Tool version not found");
      if (tool.backendService.status !== "ACTIVE") {
        throw new BadRequestException(
          "Disabled backend service cannot be published",
        );
      }
      validateSchemaDefinition(version.inputSchema);
      validateSchemaDefinition(version.outputSchema);
      if (!tool.accessPolicies.some((policy) => policy.canExecute)) {
        throw new BadRequestException(
          "Tool has no execution permission policy",
        );
      }
      const privacyPolicy = version.privacyPolicyKey
        ? await tx.privacyPolicy.findFirst({
            where: {
              organizationId,
              policyKey: version.privacyPolicyKey,
              status: "ACTIVE",
            },
            select: { id: true, version: true },
          })
        : null;
      if (version.privacyPolicyKey && !privacyPolicy) {
        throw new BadRequestException("Active privacy policy not found");
      }
      if (tool.publications[0]) {
        await tx.toolPublication.update({
          where: { id: tool.publications[0].id },
          data: { status: "REPLACED" },
        });
      }
      const publication = await tx.toolPublication.create({
        data: {
          organizationId,
          toolId,
          versionId: version.id,
          publishedByUserId: userId,
          executionSnapshot: {
            backendServiceId: tool.backendServiceId,
            backendBaseUrl: tool.backendService.baseUrl,
            authMode: tool.backendService.authMode,
            versionId: version.id,
            privacyPolicyKey: version.privacyPolicyKey,
            privacyPolicyId: privacyPolicy?.id ?? null,
            privacyPolicyVersion: privacyPolicy?.version ?? null,
          },
        },
        select: {
          id: true,
          toolId: true,
          versionId: true,
          status: true,
          createdAt: true,
        },
      });
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "tool.published",
        category: "TOOL",
        severity: "HIGH",
        resourceType: "Tool",
        resourceId: tool.id,
        metadata: { version: version.version },
      });
      return publication;
    });
  }

  disable(toolId: string, reason: string) {
    const { organizationId, userId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      await this.lockToolLifecycle(tx, organizationId, toolId);
      const active = await tx.toolPublication.findFirst({
        where: { organizationId, toolId, status: "ACTIVE" },
        select: { id: true },
      });
      if (!active) throw new NotFoundException("Active publication not found");
      const publication = await tx.toolPublication.update({
        where: { id: active.id },
        data: {
          status: "DISABLED",
          disabledAt: new Date(),
          disabledReason: reason.trim().slice(0, 500),
        },
        select: { id: true, status: true, disabledAt: true },
      });
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "tool.disabled",
        category: "TOOL",
        severity: "HIGH",
        resourceType: "Tool",
        resourceId: toolId,
      });
      return publication;
    });
  }

  rollback(toolId: string, targetVersion: number, reason: string) {
    const { organizationId, userId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      await this.lockToolLifecycle(tx, organizationId, toolId);
      const tool = await tx.tool.findFirst({
        where: { id: toolId, organizationId, status: "DRAFT" },
        include: {
          backendService: true,
          accessPolicies: true,
          publications: { where: { status: "ACTIVE" }, take: 1 },
        },
      });
      if (!tool) throw new NotFoundException("Tool not found");
      if (tool.backendService.status !== "ACTIVE") throw new BadRequestException("Disabled backend service cannot be published");
      const version = await tx.toolVersion.findFirst({
        where: { organizationId, toolId, version: targetVersion },
      });
      if (!version) throw new NotFoundException("Tool version not found");
      validateSchemaDefinition(version.inputSchema);
      validateSchemaDefinition(version.outputSchema);
      validateMapping(version.requestMapping as Record<string, unknown>);
      validateMapping(version.responseMapping as Record<string, unknown>);
      if (!tool.accessPolicies.some((policy) => policy.canExecute)) throw new BadRequestException("Tool has no execution permission policy");
      const privacyPolicy = version.privacyPolicyKey
        ? await tx.privacyPolicy.findFirst({ where: { organizationId, policyKey: version.privacyPolicyKey, status: "ACTIVE" }, select: { id: true, version: true } })
        : null;
      if (version.privacyPolicyKey && !privacyPolicy) throw new BadRequestException("Active privacy policy not found");
      const active = tool.publications[0];
      if (active) await tx.toolPublication.update({ where: { id: active.id }, data: { status: "REPLACED" } });
      const publication = await tx.toolPublication.create({
        data: {
          organizationId, toolId, versionId: version.id, publishedByUserId: userId,
          executionSnapshot: {
            backendServiceId: tool.backendServiceId,
            backendBaseUrl: tool.backendService.baseUrl,
            authMode: tool.backendService.authMode,
            versionId: version.id,
            privacyPolicyKey: version.privacyPolicyKey,
            privacyPolicyId: privacyPolicy?.id ?? null,
            privacyPolicyVersion: privacyPolicy?.version ?? null,
          },
        },
        select: { id: true, toolId: true, versionId: true, status: true, createdAt: true },
      });
      await this.audit.recordInTransaction(tx, {
        actorId: userId, actorType: "user", eventType: "tool.rolled_back", category: "TOOL", severity: "HIGH",
        resourceType: "Tool", resourceId: toolId,
        metadata: { version: targetVersion, reasonCode: reason },
      });
      return publication;
    });
  }

  setAccessPolicy(toolId: string, role: MembershipRole, canExecute: boolean) {
    const { organizationId, userId } = requireTenantContext();
    return withTenantTransaction(this.prisma, async (tx) => {
      const tool = await tx.tool.findFirst({
        where: { id: toolId, organizationId },
        select: { id: true },
      });
      if (!tool) throw new NotFoundException("Tool not found");
      const policy = await tx.toolAccessPolicy.upsert({
        where: { organizationId_toolId_role: { organizationId, toolId, role } },
        create: { organizationId, toolId, role, canExecute },
        update: { canExecute },
      });
      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: "user",
        eventType: "tool.access_policy.updated",
        category: "AUTHORIZATION",
        severity: "HIGH",
        resourceType: "Tool",
        resourceId: toolId,
        metadata: { status: canExecute ? "allowed" : "denied" },
      });
      return policy;
    });
  }

  async executePublished(
    toolName: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const context = requireTenantContext();
    const normalizedName = normalizeToolName(toolName);
    if (context.role === "SYSTEM") {
      await this.recordDeniedInvocation(context.userId, context.resolvedVia, "system_principal");
      throw new ForbiddenException(
        "System principal cannot execute tenant tools",
      );
    }
    if (!hasRolePermission(context.role, "tool:execute")) {
      await this.recordDeniedInvocation(context.userId, context.resolvedVia, "role_permission_missing");
      throw new ForbiddenException("Principal cannot execute tools");
    }
    if (
      context.resolvedVia === "api_key" &&
      !context.permissions?.includes("tool:execute")
    ) {
      await this.recordDeniedInvocation(context.userId, context.resolvedVia, "api_key_scope_missing");
      throw new ForbiddenException("API key is not scoped for tool execution");
    }
    const role = context.role as MembershipRole;
    type PublishedTool = Prisma.ToolGetPayload<{
      include: {
        backendService: true;
        publications: { include: { version: true } };
      };
    }>;
    const tool = await withTenantTransaction<PublishedTool | null>(
      this.prisma,
      (tx) =>
        tx.tool.findFirst({
          where: {
            organizationId: context.organizationId,
            normalizedName,
            status: "DRAFT",
            accessPolicies: {
              some: { role, canExecute: true },
            },
            publications: { some: { status: "ACTIVE" } },
          },
          include: {
            backendService: true,
            publications: {
              where: { status: "ACTIVE" },
              take: 1,
              include: { version: true },
            },
          },
        }),
    );
    if (!tool || !tool.publications[0]) {
      await this.recordDeniedInvocation(context.userId, context.resolvedVia, "published_tool_not_found");
      throw new NotFoundException("Published tool not found");
    }

    const publication = tool.publications[0];
    const version = publication.version;
    const snapshot = publication.executionSnapshot as Record<string, unknown>;
    const privacyPolicyId =
      typeof snapshot.privacyPolicyId === "string"
        ? snapshot.privacyPolicyId
        : undefined;
    const startedAt = Date.now();
    try {
      if (
        snapshot.backendServiceId !== tool.backendServiceId ||
        snapshot.backendBaseUrl !== tool.backendService.baseUrl ||
        snapshot.authMode !== tool.backendService.authMode ||
        snapshot.versionId !== version.id
      ) {
        throw new BadRequestException(
          "Published execution configuration changed; publish a new version",
        );
      }
      if (!validateJson(version.inputSchema, input)) {
        throw new BadRequestException("Tool input does not match its schema");
      }
      const filteredInput = version.privacyPolicyKey
        ? await this.privacy.applyPublishedVersion(
            privacyPolicyId!,
            "INPUT",
            input,
          )
        : input;
      const request = renderBackendRequest(
        version.requestMapping as Record<string, unknown>,
        filteredInput,
      );
      const upstream = await this.executor.execute(
        tool.backendServiceId,
        request.method,
        request.path,
        request.body === undefined ? undefined : JSON.stringify(request.body),
        signal,
      );
      if (upstream.status < 200 || upstream.status >= 300) {
        throw new BadGatewayException(
          "Backend returned an unsuccessful status",
        );
      }
      let upstreamValue: unknown;
      if (upstream.contentType?.toLowerCase().includes("application/json")) {
        try {
          upstreamValue = JSON.parse(upstream.body.toString("utf8"));
        } catch {
          throw new BadGatewayException("Backend returned invalid JSON");
        }
      } else {
        upstreamValue = upstream.body.toString("utf8");
      }
      const mapped = renderToolResponse(
        version.responseMapping as Record<string, unknown>,
        upstreamValue,
      );
      if (!validateJson(version.outputSchema, mapped)) {
        throw new BadGatewayException(
          "Backend result does not match the tool output schema",
        );
      }
      const filteredOutput = version.privacyPolicyKey
        ? await this.privacy.applyPublishedVersion(
            privacyPolicyId!,
            "OUTPUT",
            mapped,
          )
        : mapped;
      await this.audit.record({
        actorId: context.userId,
        actorType: context.resolvedVia === "api_key" ? "api_key" : "user",
        eventType: "tool.invoked",
        category: "TOOL",
        severity: "INFO",
        resourceType: "Tool",
        resourceId: tool.id,
        outcome: upstream.status >= 400 ? "FAILURE" : "SUCCESS",
        upstreamCode: `HTTP_${upstream.status}`,
        durationMs: Date.now() - startedAt,
      });
      return filteredOutput;
    } catch (error) {
      await this.audit.record({
        actorId: context.userId,
        actorType: context.resolvedVia === "api_key" ? "api_key" : "user",
        eventType: "tool.invocation.failed",
        category: "TOOL",
        severity: "HIGH",
        outcome: error instanceof ForbiddenException ? "DENIED" : "FAILURE",
        resourceType: "Tool",
        resourceId: tool.id,
        metadata: {
          reasonCode:
            error instanceof BadRequestException
              ? "invalid_input_or_policy"
              : "execution_failed",
        },
      });
      throw error;
    }
  }

  private async lockToolLifecycle(
    tx: Prisma.TransactionClient,
    organizationId: string,
    toolId: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`tool-lifecycle:${organizationId}:${toolId}`}, 0))::text`;
  }

  private recordDeniedInvocation(actorId: string, resolvedVia: string, reasonCode: string) {
    return this.audit.record({
      actorId: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(actorId)
        ? actorId
        : undefined,
      actorType: resolvedVia === "api_key" ? "api_key" : "user",
      eventType: "tool.invocation.denied",
      category: "TOOL",
      severity: "HIGH",
      outcome: "DENIED",
      resourceType: "Tool",
      metadata: { reasonCode },
    });
  }
}
