import { type ArgumentsHost } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { paginatedResponse } from "../src/common/dto/paginated-response.dto";
import { GlobalExceptionFilter } from "../src/common/filters/global-exception.filter";

function filterHarness(): { host: ArgumentsHost; response: Response } {
  const request = {
    id: "rest-request-1",
    path: "/api/v1/resource",
    originalUrl: "/api/v1/resource",
    method: "POST",
    header: jest.fn(),
  } as unknown as Request;
  const response = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  } as unknown as Response;
  return {
    response,
    host: {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost,
  };
}

describe("GW shared contracts", () => {
  // GlobalExceptionFilter reads loadEnvironment() (bare, real process.env) in
  // a field initializer. This suite previously relied on another test file
  // happening to set these vars first and leaving them in process.env for
  // the rest of the --runInBand run — a latent ordering dependency that
  // surfaced as a failure once new test files changed Jest's run order.
  // Setting them explicitly here makes this suite correct regardless of
  // what else has or hasn't run yet.
  beforeAll(() => {
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@localhost:5432/test",
    });
  });

  it("returns bounded pagination metadata", () => {
    expect(paginatedResponse(["a", "b"], 5, 2, 2)).toEqual({
      data: ["a", "b"],
      meta: { total: 5, limit: 2, offset: 2, hasMore: true },
    });
  });

  it.each([
    ["P2002", 409, "CONFLICT"],
    ["P2025", 404, "NOT_FOUND"],
    ["P2003", 400, "INVALID_REFERENCE"],
  ])("maps Prisma %s into a stable REST error", (code, status, errorCode) => {
    const { host, response } = filterHarness();
    const exception = new Prisma.PrismaClientKnownRequestError(
      "private database detail",
      {
        code,
        clientVersion: "6.19.3",
      },
    );

    new GlobalExceptionFilter().catch(exception, host);

    expect(response.status).toHaveBeenCalledWith(status);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: errorCode,
          requestId: "rest-request-1",
        }),
      }),
    );
    expect(
      JSON.stringify((response.json as jest.Mock).mock.calls[0][0]),
    ).not.toContain("private database detail");
  });
});
