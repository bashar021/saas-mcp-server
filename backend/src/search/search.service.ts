import { Injectable } from "@nestjs/common";
import { hasRolePermission } from "../rbac/permissions";
import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";
import { PrismaService } from "../database/prisma.service";
import { withTenantTransaction } from "../database/with-tenant-transaction";
import { requireTenantContext } from "../database/tenant-context.store";
import { isApiKeySessionId } from "../auth/api-key/api-key.service";
import type { SearchQueryDto } from "./search.dto";

type SearchRow = {
  type: string;
  id: string;
  name: string;
  description?: string;
  status?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(user: AuthenticatedUser, query: SearchQueryDto) {
    const { organizationId } = requireTenantContext();
    const q = query.q.trim();
    const can = (
      permission:
        "tool:manage" | "tool:execute" | "backend:manage" | "audit:read",
    ) =>
      hasRolePermission(user.role, permission) &&
      (!isApiKeySessionId(user.sessionId) ||
        (user.permissions ?? []).includes(permission));
    return withTenantTransaction(this.prisma, async (tx) => {
      const results: SearchRow[] = [];
      const facets: Record<string, number> = {};
      const want = (type: string) =>
        query.type === "all" || query.type === type;
      const take = query.offset + query.limit + 1;
      const direction = query.direction;
      const orderBy =
        query.sort === "name"
          ? [{ name: direction }, { id: "asc" as const }]
          : query.sort === "createdAt"
            ? [{ createdAt: direction }, { id: "asc" as const }]
            : query.sort === "updatedAt"
              ? [{ updatedAt: direction }, { id: "asc" as const }]
              : [{ updatedAt: "desc" as const }, { id: "asc" as const }];

      if (want("tools") && (can("tool:manage") || can("tool:execute"))) {
        const where = {
          organizationId,
          status: { not: "ARCHIVED" as const },
          OR: [
            { name: { contains: q, mode: "insensitive" as const } },
            { description: { contains: q, mode: "insensitive" as const } },
          ],
        };
        const [rows, count] = await Promise.all([
          tx.tool.findMany({
            where,
            select: {
              id: true,
              name: true,
              description: true,
              status: true,
              createdAt: true,
              updatedAt: true,
            },
            take,
            orderBy,
          }),
          tx.tool.count({ where }),
        ]);
        facets.tools = count;
        results.push(...rows.map((row) => ({ type: "tool", ...row })));
      }
      if (want("backends") && can("backend:manage")) {
        const where = {
          organizationId,
          OR: [
            { name: { contains: q, mode: "insensitive" as const } },
            { slug: { contains: q, mode: "insensitive" as const } },
          ],
        };
        const backendOrder =
          query.sort === "name"
            ? [{ name: direction }, { id: "asc" as const }]
            : orderBy;
        const [rows, count] = await Promise.all([
          tx.backendService.findMany({
            where,
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              createdAt: true,
              updatedAt: true,
            },
            take,
            orderBy: backendOrder,
          }),
          tx.backendService.count({ where }),
        ]);
        facets.backends = count;
        results.push(
          ...rows.map((row) => ({
            type: "backend",
            id: row.id,
            name: row.name,
            description: row.slug,
            status: row.status,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          })),
        );
      }
      if (want("audit") && can("audit:read")) {
        const where = {
          organizationId,
          OR: [
            { eventType: { contains: q, mode: "insensitive" as const } },
            { resourceType: { contains: q, mode: "insensitive" as const } },
          ],
        };
        const auditOrder =
          query.sort === "name" || query.sort === "relevance"
            ? [{ eventType: direction }, { id: "asc" as const }]
            : [{ createdAt: direction }, { id: "asc" as const }];
        const [rows, count] = await Promise.all([
          tx.auditEvent.findMany({
            where,
            select: {
              id: true,
              eventType: true,
              resourceType: true,
              createdAt: true,
            },
            take,
            orderBy: auditOrder,
          }),
          tx.auditEvent.count({ where }),
        ]);
        facets.audit = count;
        results.push(
          ...rows.map(
            (row) =>
              ({
                type: "audit",
                id: row.id,
                name: row.eventType,
                description: row.resourceType ?? undefined,
                createdAt: row.createdAt,
              }) as SearchRow,
          ),
        );
      }
      const stable = results.sort((a, b) => {
        if (query.sort === "name")
          return (
            (query.direction === "asc" ? 1 : -1) *
              a.name.localeCompare(b.name) ||
            a.type.localeCompare(b.type) ||
            a.id.localeCompare(b.id)
          );
        const av =
          (query.sort === "createdAt"
            ? a.createdAt
            : (a.updatedAt ?? a.createdAt)
          )?.getTime() ?? 0;
        const bv =
          (query.sort === "createdAt"
            ? b.createdAt
            : (b.updatedAt ?? b.createdAt)
          )?.getTime() ?? 0;
        return (
          (query.direction === "asc" ? av - bv : bv - av) ||
          a.type.localeCompare(b.type) ||
          a.id.localeCompare(b.id)
        );
      });
      const total = Object.values(facets).reduce(
        (sum, count) => sum + count,
        0,
      );
      const data = stable.slice(query.offset, query.offset + query.limit);
      return {
        data,
        total,
        facets,
        limit: query.limit,
        offset: query.offset,
        hasMore: query.offset + data.length < total,
      };
    });
  }
}
