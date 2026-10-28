import type { NextFunction, Request, Response } from "express";
import { CorrelationIdMiddleware } from "../src/common/correlation-id.middleware";

describe("CorrelationIdMiddleware", () => {
  it("preserves a safe caller correlation id", () => {
    const request = {
      headers: {},
      header: jest.fn().mockReturnValue("request-123"),
    };
    const response = { setHeader: jest.fn() };
    const next = jest.fn();

    new CorrelationIdMiddleware().use(
      request as unknown as Request,
      response as unknown as Response,
      next as NextFunction,
    );

    expect(response.setHeader).toHaveBeenCalledWith(
      "x-correlation-id",
      "request-123",
    );
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("replaces unsafe input with a generated id", () => {
    const request = {
      headers: {},
      header: jest.fn().mockReturnValue("bad id\n"),
    };
    const response = { setHeader: jest.fn() };

    new CorrelationIdMiddleware().use(
      request as unknown as Request,
      response as unknown as Response,
      jest.fn() as NextFunction,
    );

    const generated = (response.setHeader as jest.Mock).mock
      .calls[0][1] as string;
    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
  });
});
