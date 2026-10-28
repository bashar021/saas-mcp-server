import { type ArgumentsHost, NotFoundException } from "@nestjs/common";
import * as Sentry from "@sentry/nestjs";
import type { Request, Response } from "express";
import { GlobalExceptionFilter } from "../src/common/filters/global-exception.filter";

// jest.spyOn(Sentry, "captureException") fails with "Cannot redefine
// property" — @sentry/nestjs re-exports it as a non-configurable binding.
// A custom transport observes real captured events without needing to spy
// on the SDK's own exports, and is closer to an actual integration test.
function fakeTransport(sent: unknown[]) {
  return () => ({
    send: async (envelope: unknown) => {
      sent.push(envelope);
      return {};
    },
    flush: async () => true,
  });
}

describe("GlobalExceptionFilter Sentry integration", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@localhost:5432/test",
    });
  });

  afterEach(() => {
    Sentry.getClient()?.close(0);
  });

  const request = {
    id: "req-1",
    path: "/api/v1/tools",
    originalUrl: "/api/v1/tools",
    method: "GET",
    header: jest.fn(),
  } as unknown as Request;
  const response = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  } as unknown as Response;
  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;

  it("does not send an event when Sentry is not initialized", async () => {
    expect(Sentry.isInitialized()).toBe(false);

    new GlobalExceptionFilter().catch(new Error("boom"), host);

    // Nothing to flush — there is no client. The assertion is simply that
    // the call above did not throw trying to reach an uninitialized SDK.
    expect(Sentry.isInitialized()).toBe(false);
  });

  it("sends an event for a 5xx exception", async () => {
    const sent: unknown[] = [];
    Sentry.init({
      dsn: "https://examplePublicKey@o0.ingest.sentry.io/0",
      transport: fakeTransport(sent),
    });

    new GlobalExceptionFilter().catch(new Error("boom"), host);
    await Sentry.flush(1000);

    expect(sent).toHaveLength(1);
  });

  it("does not send an event for a 4xx exception", async () => {
    const sent: unknown[] = [];
    Sentry.init({
      dsn: "https://examplePublicKey@o0.ingest.sentry.io/0",
      transport: fakeTransport(sent),
    });

    new GlobalExceptionFilter().catch(new NotFoundException("missing"), host);
    await Sentry.flush(1000);

    expect(sent).toHaveLength(0);
  });
});
