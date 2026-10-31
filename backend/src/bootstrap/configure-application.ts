import {
  INestApplication,
  RequestMethod,
  ValidationPipe,
  VersioningType,
} from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import compression from "compression";
import cookieParser from "cookie-parser";
import { json, urlencoded } from "express";
import type { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import { CorrelationIdMiddleware } from "../common/correlation-id.middleware";
import { CsrfMiddleware } from "../auth/csrf.middleware";
import type { Environment } from "../config/environment";

export function configureApplication(
  app: INestApplication,
  environment: Environment,
): void {
  const express = app.getHttpAdapter().getInstance() as {
    set(name: string, value: unknown): void;
  };
  express.set("trust proxy", environment.TRUST_PROXY_HOPS);
  express.set("x-powered-by", false);

  const correlationIds = new CorrelationIdMiddleware();
  app.use(correlationIds.use.bind(correlationIds));
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc:
            environment.NODE_ENV === "production"
              ? ["'self'"]
              : ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", "data:"],
          connectSrc: ["'self'"],
          frameSrc: ["'none'"],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
      strictTransportSecurity:
        environment.NODE_ENV === "production"
          ? { maxAge: 31_536_000, includeSubDomains: true, preload: true }
          : false,
      referrerPolicy: { policy: "strict-origin-when-cross-origin" },
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: "same-origin" },
      crossOriginResourcePolicy: { policy: "same-origin" },
      permittedCrossDomainPolicies: { permittedPolicies: "none" },
      dnsPrefetchControl: { allow: false },
    }),
  );
  const allowedHosts = new Set(
    environment.ALLOWED_HOSTS.split(",")
      .map((host) =>
        host
          .trim()
          .toLowerCase()
          .replace(/^\[|\]$/g, ""),
      )
      .filter(Boolean),
  );
  app.use((request: Request, response: Response, next: NextFunction) => {
    const hostHeader = request.headers.host ?? "";
    let hostname = "";
    try {
      if (!hostHeader || /[@/\\\s]/.test(hostHeader))
        throw new TypeError("invalid-host");
      hostname = new URL(`http://${hostHeader}`).hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, "");
    } catch {
      /* rejected below */
    }
    if (!hostname || !allowedHosts.has(hostname)) {
      response
        .status(400)
        .json({ statusCode: 400, message: "Invalid Host header" });
      return;
    }
    next();
  });
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.setHeader(
      "Permissions-Policy",
      "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
    );
    next();
  });
  // AUTH plan section 17: needed before CsrfMiddleware/AuthController can
  // read the refresh-token and CSRF cookies.
  app.use(cookieParser());
  const csrf = new CsrfMiddleware();
  app.use(csrf.use.bind(csrf));
  app.use(
    compression({
      filter: (request, response) => {
        if (
          request.path === "/mcp" ||
          request.headers.accept?.includes("text/event-stream")
        ) {
          return false;
        }
        return compression.filter(request, response);
      },
    }),
  );
  app.use(
    "/api/v1/billing/webhooks/stripe",
    json({
      limit: "1mb",
      verify: (request, _response, body) => {
        (request as typeof request & { rawBody?: Buffer }).rawBody =
          Buffer.from(body);
      },
    }),
  );
  app.use(
    json({
      limit: environment.REQUEST_BODY_LIMIT,
      verify: (request, _response, body) => {
        if (
          (
            request as typeof request & { originalUrl?: string }
          ).originalUrl?.includes("/billing/webhooks/stripe")
        ) {
          (request as typeof request & { rawBody?: Buffer }).rawBody =
            Buffer.from(body);
        }
      },
    }),
  );
  app.use(
    urlencoded({ extended: true, limit: environment.REQUEST_BODY_LIMIT }),
  );

  app.enableCors({
    origin: environment.CORS_ORIGINS,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Request-Id",
      "X-Correlation-Id",
      "X-Organization-Slug",
      "X-CSRF-Token",
    ],
    exposedHeaders: [
      "X-Request-Id",
      "X-Correlation-Id",
      "X-RateLimit-Limit",
      "X-RateLimit-Remaining",
      "X-RateLimit-Reset",
      "Retry-After",
    ],
    credentials: true,
    maxAge: environment.CORS_MAX_AGE_SECONDS,
  });

  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: "1",
    prefix: "v",
  });
  app.setGlobalPrefix("api", {
    exclude: [
      { path: "health/live", method: RequestMethod.GET },
      { path: "health/ready", method: RequestMethod.GET },
      // observability-stack-plan.md section 5: Prometheus scrapes a stable,
      // unversioned /metrics path, like health.
      { path: "metrics", method: RequestMethod.GET },
      // AUTH plan section 6: standard `/.well-known/` path convention,
      // unversioned like health/metrics.
      { path: ".well-known/jwks.json", method: RequestMethod.GET },
      { path: ".well-known/security.txt", method: RequestMethod.GET },
      {
        path: ".well-known/openid-configuration",
        method: RequestMethod.GET,
      },
      // MCP Streamable HTTP uses a stable, unversioned protocol endpoint.
      { path: "mcp", method: RequestMethod.ALL },
    ],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.enableShutdownHooks();

  if (environment.NODE_ENV !== "production") {
    const swaggerConfig = new DocumentBuilder()
      .setTitle("MCP SaaS API")
      .setDescription("Management and platform REST API")
      .setVersion(environment.APP_VERSION)
      .addBearerAuth()
      .build();
    SwaggerModule.setup(
      "docs",
      app,
      SwaggerModule.createDocument(app, swaggerConfig),
      {
        swaggerOptions: { persistAuthorization: true },
      },
    );
  }
}
