import { Span, SpanStatusCode, trace } from "@opentelemetry/api";

const tracer = trace.getTracer("mcp-server");

/**
 * observability-stack-plan.md section 16 (Custom Spans). No business logic
 * exists yet to instrument meaningfully (the plan's own high-value examples
 * — tool execution, webhook delivery, Stripe calls, auth flows — all belong
 * to modules that are not built); this utility ships now so each domain
 * module wraps its own variable-latency operations with it as it lands,
 * rather than every module reinventing the pattern.
 */
export function withSpan<T>(
  name: string,
  fn: (span: Span) => Promise<T>,
  attributes?: Record<string, string | number | boolean>,
): Promise<T> {
  return tracer.startActiveSpan(name, async (span) => {
    try {
      if (attributes) span.setAttributes(attributes);
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      span.setStatus({ code: SpanStatusCode.ERROR, message });
      if (error instanceof Error) span.recordException(error);
      throw error;
    } finally {
      span.end();
    }
  });
}
