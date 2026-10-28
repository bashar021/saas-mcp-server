import { context, trace } from "@opentelemetry/api";
import { AsyncHooksContextManager } from "@opentelemetry/context-async-hooks";
import { BasicTracerProvider } from "@opentelemetry/sdk-trace-base";

// observability-stack-plan.md section 10: mirrors the mixin() function
// configured in gateway.module.ts's LoggerModule.forRootAsync — tested in
// isolation since exercising it through a full Nest/pino boot would need a
// running OTel SDK to produce a real active span.
function mixin(): Record<string, string> {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext
    ? { traceId: spanContext.traceId, spanId: spanContext.spanId }
    : {};
}

describe("log correlation mixin", () => {
  // The default global context manager is a no-op (context.with() does not
  // actually make a span "active"). A real context manager must be
  // registered to exercise the ambient trace.getActiveSpan() lookup the
  // mixin relies on — this is exactly what NodeSDK.start() does in
  // production via auto-instrumentations-node.
  const contextManager = new AsyncHooksContextManager();
  beforeAll(() => {
    contextManager.enable();
    context.setGlobalContextManager(contextManager);
  });
  afterAll(() => {
    // Resets the global context manager back to the no-op default so this
    // test's side effect doesn't leak into other test files sharing this
    // same Jest worker process under --runInBand.
    context.disable();
  });

  it("returns no fields when there is no active span", () => {
    expect(mixin()).toEqual({});
  });

  it("returns traceId and spanId when a span is active", () => {
    const provider = new BasicTracerProvider();
    const tracer = provider.getTracer("test");
    const span = tracer.startSpan("test-span");
    const activeContext = trace.setSpan(context.active(), span);

    context.with(activeContext, () => {
      const fields = mixin();
      expect(fields.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(fields.spanId).toMatch(/^[0-9a-f]{16}$/);
    });

    span.end();
    void provider.shutdown();
  });
});
