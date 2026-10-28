import { BadRequestException, type ArgumentsHost } from "@nestjs/common";
import type { Request, Response } from "express";
import { GlobalExceptionFilter } from "../src/common/filters/global-exception.filter";

describe("GlobalExceptionFilter protocol boundaries", () => {
  // See the identical comment in gateway-contracts.spec.ts: this suite
  // reads loadEnvironment() via a field initializer and previously relied
  // on another test file's residual process.env mutation.
  beforeAll(() => {
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@localhost:5432/test",
    });
  });

  it("keeps MCP errors in a JSON-RPC shape instead of the REST envelope", () => {
    const request = {
      id: "mcp-request-1",
      path: "/mcp",
      originalUrl: "/mcp",
      method: "POST",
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

    new GlobalExceptionFilter().catch(
      new BadRequestException("Invalid MCP request"),
      host,
    );

    expect(response.json).toHaveBeenCalledWith({
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32000,
        message: "Invalid MCP request",
        data: { requestId: "mcp-request-1", httpStatus: 400 },
      },
    });
  });
});
