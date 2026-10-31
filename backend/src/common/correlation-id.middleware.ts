import { randomUUID } from "node:crypto";
import { Injectable, NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

const REQUEST_ID_HEADER = "x-request-id";
const CORRELATION_HEADER = "x-correlation-id";
const SAFE_CORRELATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    const supplied = request.header(CORRELATION_HEADER);
    const correlationId =
      supplied && SAFE_CORRELATION_ID.test(supplied) ? supplied : randomUUID();
    const requestId = randomUUID();

    request.id = requestId;
    request.headers[REQUEST_ID_HEADER] = requestId;
    request.headers[CORRELATION_HEADER] = correlationId;
    response.setHeader(REQUEST_ID_HEADER, requestId);
    response.setHeader(CORRELATION_HEADER, correlationId);
    next();
  }
}
