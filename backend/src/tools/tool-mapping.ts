import { BadRequestException } from "@nestjs/common";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

function readPath(root: unknown, path: string): unknown {
  const parts = path.split(".");
  if (
    parts.length > 20 ||
    parts.some(
      (part) =>
        !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(part) ||
        ["__proto__", "prototype", "constructor"].includes(part),
    )
  ) {
    throw new BadRequestException("Tool mapping reference is invalid");
  }
  let value = root;
  for (const part of parts) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, part)) {
      return undefined;
    }
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function render(
  value: unknown,
  root: unknown,
  namespace: "input" | "response",
): unknown {
  if (Array.isArray(value))
    return value.map((item) => render(item, root, namespace));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length === 1 && typeof record.$from === "string") {
    if (!record.$from.startsWith(`${namespace}.`)) {
      throw new BadRequestException(
        `Tool mapping can only read ${namespace} fields`,
      );
    }
    const result = readPath(root, record.$from.slice(namespace.length + 1));
    if (result === undefined)
      throw new BadRequestException("Tool mapping input is missing");
    return result;
  }
  const output: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const [key, child] of Object.entries(record)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) continue;
    output[key] = render(child, root, namespace);
  }
  return output;
}

export function renderBackendRequest(
  mapping: Record<string, unknown>,
  input: unknown,
) {
  const method = mapping.method;
  const path = mapping.path;
  if (typeof method !== "string" || !METHODS.has(method)) {
    throw new BadRequestException("Tool HTTP method mapping is invalid");
  }
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("?") ||
    path.includes("#") ||
    path.includes("..")
  ) {
    throw new BadRequestException("Tool HTTP path mapping is invalid");
  }
  const renderedPath = path.replace(
    /\{\{input\.([A-Za-z0-9_.-]+)\}\}/g,
    (_match, field: string) => {
      const value = readPath(input, field);
      if (
        value === undefined ||
        (typeof value !== "string" && typeof value !== "number")
      ) {
        throw new BadRequestException(
          "Tool path parameter must be a string or number",
        );
      }
      return encodeURIComponent(String(value));
    },
  );
  if (renderedPath.includes("{{")) {
    throw new BadRequestException(
      "Tool path mapping contains an invalid placeholder",
    );
  }
  const body =
    mapping.body === undefined
      ? undefined
      : render(mapping.body, input, "input");
  return { method, path: renderedPath, body };
}

export function renderToolResponse(
  mapping: Record<string, unknown>,
  response: unknown,
) {
  return render(mapping, response, "response");
}
