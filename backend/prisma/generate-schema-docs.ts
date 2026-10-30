import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";

/**
 * DB plan section 22 (Schema Documentation & ERD Generation). A hand-rolled,
 * zero-new-runtime-dependency doc generator rather than prisma-erd-generator:
 * that tool shells out to Graphviz, which is an extra native dependency this
 * project does not otherwise need. This script introspects the same DMMF
 * data Prisma Client already loads and emits a deterministic Markdown
 * reference (models, fields, relations, indexes) and Mermaid ERD to
 * docs/schema.md.
 *
 * Run via `npm run db:docs`. Regenerate after any schema.prisma change.
 */

function formatField(field: Prisma.DMMF.Field): string {
  const flags: string[] = [];
  if (field.isId) flags.push("id");
  if (field.isUnique) flags.push("unique");
  if (field.isList) flags.push("list");
  if (!field.isRequired) flags.push("nullable");
  const type = field.isList ? `${field.type}[]` : field.type;
  const flagSuffix = flags.length > 0 ? ` (${flags.join(", ")})` : "";
  return `| \`${field.name}\` | ${type}${flagSuffix} |`;
}

function generateDocs(): string {
  const { models } = Prisma.dmmf.datamodel;
  const lines: string[] = [
    "# Schema Reference",
    "",
    "Generated from `prisma/schema.prisma` by `npm run db:docs`. Do not edit by hand.",
    "",
  ];

  for (const model of models) {
    lines.push(`## ${model.name}`, "");
    lines.push("| Field | Type |", "|---|---|");
    for (const field of model.fields.filter((f) => f.kind !== "object")) {
      lines.push(formatField(field));
    }
    lines.push("");

    const relations = model.fields.filter((f) => f.kind === "object");
    if (relations.length > 0) {
      lines.push("**Relations**", "");
      for (const relation of relations) {
        const direction = relation.isList ? "has many" : "belongs to";
        lines.push(
          `- ${direction} \`${relation.type}\` via \`${relation.name}\``,
        );
      }
      lines.push("");
    }

    const uniqueIndexes = model.uniqueFields.filter(
      (fields) => fields.length > 1,
    );
    if (uniqueIndexes.length > 0) {
      lines.push("**Composite unique constraints**", "");
      for (const fields of uniqueIndexes) {
        lines.push(`- (${fields.join(", ")})`);
      }
      lines.push("");
    }
  }

  lines.push("## Entity Relationship Diagram", "", "```mermaid", "erDiagram");
  const emittedRelations = new Set<string>();
  const relationFields = models.flatMap((model) =>
    model.fields
      .filter((field) => field.kind === "object")
      .map((relation) => ({ model, relation })),
  );
  relationFields.sort(
    (a, b) =>
      Number((b.relation.relationFromFields?.length ?? 0) > 0) -
      Number((a.relation.relationFromFields?.length ?? 0) > 0),
  );
  for (const { model, relation } of relationFields) {
    const target = relation.type;
    const relationFromFields = relation.relationFromFields ?? [];
    const relationName = relation.relationName ?? `${model.name}_${target}`;
    const relationKey = [relationName, ...[model.name, target].sort()].join(
      ":",
    );
    if (emittedRelations.has(relationKey)) continue;
    emittedRelations.add(relationKey);

    if (relationFromFields.length > 0) {
      const foreignKeyIsUnique = relationFromFields.every((fieldName) =>
        model.fields.some(
          (field) => field.name === fieldName && (field.isUnique || field.isId),
        ),
      );
      const referencingCardinality = foreignKeyIsUnique ? "o|" : "o{";
      const referencedCardinality = relation.isRequired ? "||" : "o|";
      lines.push(
        `${target} ${referencedCardinality}--${referencingCardinality} ${model.name} : "${relationName}"`,
      );
    } else if (relation.isList) {
      lines.push(`${model.name} }o--o{ ${target} : "${relationName}"`);
    }
  }
  lines.push("```", "");

  return lines.join("\n");
}

const outputPath = join(__dirname, "..", "docs", "schema.md");
writeFileSync(outputPath, generateDocs());
console.log(`Wrote ${outputPath}`);
