import { Prisma } from "@prisma/client";

/**
 * DB plan section 5/12 (Prisma Client Extensions — Soft Delete). Any model
 * that declares a `deletedAt` field in schema.prisma is automatically treated
 * as soft-delete: `delete`/`deleteMany` become `update`/`updateMany` setting
 * `deletedAt`, and regular plus throwing read operations/count exclude
 * soft-deleted rows by default. Introspects the generated DMMF at module load (not hand-maintained)
 * so a future model only needs to add the field to opt in — no code change
 * here. Today this applies to User and Organization; Membership, Session, and
 * PasswordHistory are hard-delete (no `deletedAt` field) by design, matching
 * the plan's "security records are removed immediately" rule for sessions.
 *
 * Escape hatch for admin/restore/compliance flows that need soft-deleted
 * records: use `$queryRaw`/`$executeRaw` directly, or a second PrismaClient
 * instance built without this extension.
 */
const SOFT_DELETE_MODELS = new Set(
  Prisma.dmmf.datamodel.models
    .filter((model) => model.fields.some((field) => field.name === "deletedAt"))
    .map((model) => model.name),
);

function uncapitalize(value: string): string {
  return value.charAt(0).toLowerCase() + value.slice(1);
}

// Prisma's $allModels hooks type `args` as a union across every model's args
// shape, which TypeScript cannot narrow from a runtime Set.has() check. The
// official Prisma extension examples for this exact pattern (cross-model
// query rewriting) accept `any` at this boundary for the same reason; the
// public, generated-and-type-checked client API (`prisma.user.findMany(...)`)
// is what every other caller actually uses, so narrowing is not lost there.
type AnyArgs = Record<string, unknown> & { where?: Record<string, unknown> };
type MutatingModelDelegate = {
  update: (args: { where?: Record<string, unknown>; data: unknown }) => unknown;
  updateMany: (args: {
    where?: Record<string, unknown>;
    data: unknown;
  }) => unknown;
};

export const softDeleteExtension = Prisma.defineExtension((client) =>
  client.$extends({
    name: "soft-delete",
    query: {
      $allModels: {
        async delete({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          const typedArgs = args as AnyArgs;
          const modelClient = (
            client as unknown as Record<string, MutatingModelDelegate>
          )[uncapitalize(model)];
          return modelClient.update({
            where: typedArgs.where,
            data: { deletedAt: new Date() },
          });
        },
        async deleteMany({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          const typedArgs = args as AnyArgs;
          const modelClient = (
            client as unknown as Record<string, MutatingModelDelegate>
          )[uncapitalize(model)];
          return modelClient.updateMany({
            where: typedArgs.where,
            data: { deletedAt: new Date() },
          });
        },
        async findMany({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          const typedArgs = args as AnyArgs;
          return query({
            ...typedArgs,
            where: { ...typedArgs.where, deletedAt: null },
          } as never);
        },
        async findFirst({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          const typedArgs = args as AnyArgs;
          return query({
            ...typedArgs,
            where: { ...typedArgs.where, deletedAt: null },
          } as never);
        },
        async findFirstOrThrow({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          const typedArgs = args as AnyArgs;
          return query({
            ...typedArgs,
            where: { ...typedArgs.where, deletedAt: null },
          } as never);
        },
        // Prisma's "filtered unique queries" support non-unique fields inside
        // findUnique's `where` alongside the unique selector, so adding
        // deletedAt here is a safe passthrough rather than a findFirst rewrite.
        async findUnique({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          const typedArgs = args as AnyArgs;
          return query({
            ...typedArgs,
            where: { ...typedArgs.where, deletedAt: null },
          } as never);
        },
        async findUniqueOrThrow({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          const typedArgs = args as AnyArgs;
          return query({
            ...typedArgs,
            where: { ...typedArgs.where, deletedAt: null },
          } as never);
        },
        async count({ model, args, query }) {
          if (!SOFT_DELETE_MODELS.has(model)) {
            return query(args);
          }
          const typedArgs = args as AnyArgs;
          return query({
            ...typedArgs,
            where: { ...typedArgs.where, deletedAt: null },
          } as never);
        },
      },
    },
  }),
);
