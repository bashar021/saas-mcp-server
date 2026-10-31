import {
  validateJson,
  validateSchemaDefinition,
} from "../src/tools/json-schema";

describe("tool JSON Schema validation", () => {
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: { query: { type: "string", maxLength: 100 } },
    required: ["query"],
    additionalProperties: false,
  };

  it("validates values against the 2020-12 schema", () => {
    expect(validateJson(schema, { query: "weather" })).toBe(true);
    expect(validateJson(schema, { query: 42 })).toBe(false);
    expect(validateJson(schema, { query: "ok", extra: true })).toBe(false);
  });

  it("rejects external references and regex keywords", () => {
    expect(() =>
      validateSchemaDefinition({ $ref: "https://example.invalid/x" }),
    ).toThrow("Only local JSON Schema references are allowed");
    expect(() =>
      validateSchemaDefinition({ type: "string", pattern: ".*" }),
    ).toThrow("JSON Schema keyword 'pattern' is not supported");
  });
});
