import { randomUUID } from "node:crypto";
import { Injectable, NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

const REQUEST_ID_HEADER = "x-request-id";
const CORRELATION_HEADER = "x-correlation-id";
const SAFE_CORRELATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    const supplied =
      request.header(REQUEST_ID_HEADER) ?? request.header(CORRELATION_HEADER);
    const correlationId =
      supplied && SAFE_CORRELATION_ID.test(supplied) ? supplied : randomUUID();

    request.id = correlationId;
    request.headers[REQUEST_ID_HEADER] = correlationId;
    request.headers[CORRELATION_HEADER] = correlationId;
    response.setHeader(REQUEST_ID_HEADER, correlationId);
    response.setHeader(CORRELATION_HEADER, correlationId);
    next();
  }
}
