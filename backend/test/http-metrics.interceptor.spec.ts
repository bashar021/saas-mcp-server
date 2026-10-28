import { ExecutionContext } from "@nestjs/common";
import { of } from "rxjs";
import { EventEmitter } from "node:events";
import { HttpMetricsInterceptor } from "../src/observability/metrics/http-metrics.interceptor";
import { MetricsService } from "../src/observability/metrics/metrics.service";

function fakeResponse(): EventEmitter & { statusCode: number } {
  const response = new EventEmitter() as EventEmitter & { statusCode: number };
  response.statusCode = 200;
  return response;
}

function fakeContext(
  path: string,
  response: EventEmitter & { statusCode: number },
): ExecutionContext {
  const request = { method: "GET", path, route: { path } };
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
}

describe("HttpMetricsInterceptor", () => {
  it("records a request once the response finishes", async () => {
    const metrics = new MetricsService();
    const interceptor = new HttpMetricsInterceptor(metrics);
    const response = fakeResponse();
    const context = fakeContext("/api/v1/tools", response);

    interceptor.intercept(context, { handle: () => of("ok") }).subscribe();
    response.statusCode = 201;
    response.emit("finish");

    const output = await metrics.registry.metrics();
    expect(output).toContain(
      'http_requests_total{method="GET",path="/api/v1/tools",status="201"} 1',
    );
  });

  it("does not record excluded paths", async () => {
    const metrics = new MetricsService();
    const interceptor = new HttpMetricsInterceptor(metrics);
    const response = fakeResponse();
    const context = fakeContext("/metrics", response);

    interceptor.intercept(context, { handle: () => of("ok") }).subscribe();
    response.emit("finish");

    // The metric is registered (declared via HELP/TYPE comments) as soon as
    // the interceptor is constructed, regardless of path — only a recorded
    // *sample* (a labeled data point) proves the excluded path was skipped.
    const output = await metrics.registry.metrics();
    expect(output).not.toMatch(/http_requests_total\{/);
  });
});
