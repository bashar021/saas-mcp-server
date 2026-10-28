import { withSpan } from "../src/observability/tracing/tracing.util";

describe("withSpan", () => {
  it("resolves with the wrapped function's result", async () => {
    const result = await withSpan("test.op", async () => "value");
    expect(result).toBe("value");
  });

  it("propagates an error thrown by the wrapped function", async () => {
    await expect(
      withSpan("test.op", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });

  it("passes attributes through without throwing", async () => {
    await expect(
      withSpan(
        "test.op",
        async (span) => {
          expect(span).toBeDefined();
          return "ok";
        },
        { "test.id": "abc" },
      ),
    ).resolves.toBe("ok");
  });
});
