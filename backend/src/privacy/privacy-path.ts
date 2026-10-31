import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { PrivacyAction, PrivacyDirection } from "@prisma/client";

export interface PrivacyRuleInput {
  direction: PrivacyDirection;
  dataPath: string;
  action: PrivacyAction;
  classification: string;
  priority?: number;
}

export function parsePrivacyPath(path: string): string[] {
  const parts = path.split(".");
  if (
    path.length > 256 ||
    parts.length === 0 ||
    parts.length > 20 ||
    parts.some(
      (part) =>
        !/^(?:[A-Za-z_][A-Za-z0-9_-]*|\*)$/.test(part) ||
        ["__proto__", "prototype", "constructor"].includes(part),
    )
  ) {
    throw new BadRequestException("Privacy data path is invalid");
  }
  return parts;
}

function cloneBounded(value: unknown, depth: number): unknown {
  if (depth > 20)
    throw new BadRequestException("Payload nesting limit exceeded");
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new BadRequestException("Payload contains a non-finite number");
    return value;
  }
  if (Array.isArray(value))
    return value.map((child) => cloneBounded(child, depth + 1));
  if (typeof value !== "object")
    throw new BadRequestException("Payload contains an unsupported value");
  const result: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) continue;
    result[key] = cloneBounded(child, depth + 1);
  }
  return result;
}

function project(value: unknown, paths: string[][], depth = 0): unknown {
  if (depth > 20)
    throw new BadRequestException("Payload nesting limit exceeded");
  if (paths.some((path) => path.length === 0))
    return cloneBounded(value, depth);
  if (Array.isArray(value)) {
    const arrayPaths = paths
      .filter((path) => path[0] === "*")
      .map((path) => path.slice(1));
    if (!arrayPaths.length) return undefined;
    return value.map((item) => project(item, arrayPaths, depth + 1));
  }
  if (value === null || typeof value !== "object") return undefined;
  const input = value as Record<string, unknown>;
  const output: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const [key, child] of Object.entries(input)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) continue;
    const childPaths = paths
      .filter((path) => path[0] === key)
      .map((path) => path.slice(1));
    if (!childPaths.length) continue;
    const projected = project(child, childPaths, depth + 1);
    if (projected !== undefined) output[key] = projected;
  }
  return output;
}

function applyRule(
  value: unknown,
  segments: string[],
  action: PrivacyAction,
): unknown {
  if (segments.length === 0) {
    if (action === "BLOCK")
      throw new ForbiddenException("Payload blocked by privacy policy");
    if (action === "REDACT") return undefined;
    if (action === "MASK") {
      if (typeof value !== "string")
        throw new ForbiddenException("Privacy mask requires a string value");
      return value.length <= 4
        ? "****"
        : `${"*".repeat(Math.min(32, value.length - 4))}${value.slice(-4)}`;
    }
    return value;
  }
  const [segment, ...rest] = segments;
  if (segment === "*") {
    if (!Array.isArray(value)) return value;
    return value.map((item) => applyRule(item, rest, action));
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (!Object.hasOwn(record, segment)) return value;
  const changed = applyRule(record[segment], rest, action);
  const copy = { ...record };
  if (changed === undefined) delete copy[segment];
  else copy[segment] = changed;
  return copy;
}

export function applyPrivacyPolicy(
  payload: unknown,
  direction: PrivacyDirection,
  allowedPaths: string[],
  rules: PrivacyRuleInput[],
): unknown {
  const serialized = JSON.stringify(payload);
  if (
    serialized === undefined ||
    Buffer.byteLength(serialized, "utf8") > 1_048_576
  ) {
    throw new BadRequestException("Privacy payload exceeds the 1 MiB limit");
  }
  let result = project(payload, allowedPaths.map(parsePrivacyPath));
  if (result === undefined)
    result = Array.isArray(payload) ? [] : Object.create(null);
  const orderedRules = rules
    .filter((rule) => rule.direction === direction)
    .sort((left, right) => (left.priority ?? 100) - (right.priority ?? 100));
  for (const rule of orderedRules) {
    result = applyRule(result, parsePrivacyPath(rule.dataPath), rule.action);
    if (result === undefined)
      result = Array.isArray(payload) ? [] : Object.create(null);
  }
  return result;
}
