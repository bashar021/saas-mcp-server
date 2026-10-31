import { BadRequestException } from "@nestjs/common";
import Ajv2020, { type AnySchema, type ValidateFunction } from "ajv/dist/2020";

const ajv = new Ajv2020({
  strict: true,
  allErrors: false,
  validateFormats: false,
});
const cache = new Map<string, ValidateFunction>();
const FORBIDDEN_SCHEMA_KEYS = new Set([
  "pattern",
  "patternProperties",
  "$data",
]);

function inspectSchema(value: unknown, depth: number): void {
  if (depth > 32)
    throw new BadRequestException("JSON Schema is too deeply nested");
  if (Array.isArray(value)) {
    for (const child of value) inspectSchema(child, depth + 1);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_SCHEMA_KEYS.has(key)) {
      throw new BadRequestException(
        `JSON Schema keyword '${key}' is not supported`,
      );
    }
    if (
      key === "$ref" &&
      (typeof child !== "string" || !child.startsWith("#"))
    ) {
      throw new BadRequestException(
        "Only local JSON Schema references are allowed",
      );
    }
    inspectSchema(child, depth + 1);
  }
}

export function validateSchemaDefinition(schema: unknown): void {
  const serialized = JSON.stringify(schema);
  if (!serialized || Buffer.byteLength(serialized, "utf8") > 262144) {
    throw new BadRequestException("JSON Schema exceeds the 256 KiB limit");
  }
  inspectSchema(schema, 0);
  try {
    ajv.compile(schema as AnySchema);
  } catch {
    throw new BadRequestException(
      "JSON Schema definition is invalid or unsupported",
    );
  }
}

export function validateJson(schema: unknown, value: unknown): boolean {
  const serialized = JSON.stringify(schema);
  if (!serialized) return false;
  let validator = cache.get(serialized);
  if (!validator) {
    validateSchemaDefinition(schema);
    validator = ajv.compile(schema as AnySchema);
    cache.set(serialized, validator);
    if (cache.size > 100) cache.delete(cache.keys().next().value as string);
  }
  return validator(value) === true;
}
