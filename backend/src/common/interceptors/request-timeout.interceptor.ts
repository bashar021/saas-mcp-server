import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  RequestTimeoutException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import {
  Observable,
  TimeoutError,
  catchError,
  throwError,
  timeout,
} from "rxjs";
import { loadEnvironment } from "../../config/environment";
import { REQUEST_TIMEOUT_METADATA } from "../decorators/set-request-timeout.decorator";

@Injectable()
export class RequestTimeoutInterceptor implements NestInterceptor {
  private readonly defaultTimeoutMs = loadEnvironment().REQUEST_TIMEOUT_MS;

  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const timeoutMs =
      this.reflector.getAllAndOverride<number>(REQUEST_TIMEOUT_METADATA, [
        context.getHandler(),
        context.getClass(),
      ]) ?? this.defaultTimeoutMs;

    return next.handle().pipe(
      timeout(timeoutMs),
      catchError((error: unknown) =>
        error instanceof TimeoutError
          ? throwError(
              () => new RequestTimeoutException("Request processing timed out"),
            )
          : throwError(() => error),
      ),
    );
  }
}
