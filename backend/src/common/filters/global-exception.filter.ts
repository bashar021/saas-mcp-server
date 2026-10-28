import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import * as Sentry from "@sentry/nestjs";
import type { Request, Response } from "express";
import { loadEnvironment } from "../../config/environment";

interface ErrorDetails {
  status: number;
  code: string;
  message: string;
  details?: unknown;
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);
  private readonly isProduction = loadEnvironment().NODE_ENV === "production";

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const mapped = this.mapException(exception);
    const requestId =
      request.id ?? request.header("x-request-id") ?? "unavailable";

    if (mapped.status >= 500) {
      const error =
        exception instanceof Error ? exception : new Error("Unknown exception");
      this.logger.error({
        event: "request_failed",
        requestId,
        method: request.method,
        path: request.path,
        errorName: error.name,
        ...(this.isProduction
          ? {}
          : { errorMessage: error.message, stack: error.stack }),
      });
      // observability-stack-plan.md section 18: no-op when SENTRY_DSN is
      // unset (Sentry.isInitialized() is false) — only 5xx errors are
      // captured, matching Sentry's role as error-DETAIL tracking alongside
      // Grafana's system-HEALTH alerting.
      if (Sentry.isInitialized()) {
        Sentry.captureException(error, {
          extra: {
            requestId,
            path: request.path,
            method: request.method,
          },
        });
      }
    }

    if (request.path === "/mcp" || request.path.startsWith("/mcp/")) {
      response.status(mapped.status).json({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: mapped.status >= 500 ? -32603 : -32000,
          message: mapped.status >= 500 ? "Internal error" : mapped.message,
          data: { requestId, httpStatus: mapped.status },
        },
      });
      return;
    }

    response.status(mapped.status).json({
      error: {
        code: mapped.code,
        message: mapped.message,
        ...(mapped.details === undefined ? {} : { details: mapped.details }),
        requestId,
        timestamp: new Date().toISOString(),
        path: request.originalUrl,
      },
    });
  }

  private mapException(exception: unknown): ErrorDetails {
    if (
      typeof exception === "object" &&
      exception !== null &&
      "status" in exception &&
      exception.status === HttpStatus.PAYLOAD_TOO_LARGE
    ) {
      return {
        status: HttpStatus.PAYLOAD_TOO_LARGE,
        code: "PAYLOAD_TOO_LARGE",
        message: "Request payload is too large",
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      const prismaErrors: Record<string, ErrorDetails> = {
        P2002: {
          status: 409,
          code: "CONFLICT",
          message: "Resource already exists",
        },
        P2025: {
          status: 404,
          code: "NOT_FOUND",
          message: "Resource not found",
        },
        P2003: {
          status: 400,
          code: "INVALID_REFERENCE",
          message: "Referenced resource is invalid",
        },
      };
      return (
        prismaErrors[exception.code] ?? {
          status: 500,
          code: "DATABASE_ERROR",
          message: "A database operation failed",
        }
      );
    }

    if (!(exception instanceof HttpException)) {
      return {
        status: 500,
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      };
    }

    const status = exception.getStatus();
    const body = exception.getResponse();
    const bodyRecord =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : undefined;
    const rawMessage = bodyRecord?.message ?? exception.message;
    const message = Array.isArray(rawMessage)
      ? "Request validation failed"
      : String(rawMessage);
    const details = Array.isArray(rawMessage)
      ? rawMessage
      : bodyRecord?.details;

    return {
      status,
      code: this.codeForStatus(status),
      message,
      ...(details === undefined ? {} : { details }),
    };
  }

  private codeForStatus(status: number): string {
    const codes: Partial<Record<number, string>> = {
      [HttpStatus.BAD_REQUEST]: "BAD_REQUEST",
      [HttpStatus.UNAUTHORIZED]: "AUTHENTICATION_REQUIRED",
      [HttpStatus.FORBIDDEN]: "FORBIDDEN",
      [HttpStatus.NOT_FOUND]: "NOT_FOUND",
      [HttpStatus.REQUEST_TIMEOUT]: "REQUEST_TIMEOUT",
      [HttpStatus.CONFLICT]: "CONFLICT",
      [HttpStatus.PAYLOAD_TOO_LARGE]: "PAYLOAD_TOO_LARGE",
      [HttpStatus.TOO_MANY_REQUESTS]: "RATE_LIMIT_EXCEEDED",
      [HttpStatus.SERVICE_UNAVAILABLE]: "SERVICE_UNAVAILABLE",
    };
    return (
      codes[status] ?? (status >= 500 ? "INTERNAL_ERROR" : "REQUEST_FAILED")
    );
  }
}
