import {
  Body,
  Controller,
  Get,
  INestApplication,
  Module,
  Post,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { SkipThrottle } from "@nestjs/throttler";
import { IsString } from "class-validator";
import request from "supertest";
import { configureApplication } from "../src/bootstrap/configure-application";
import { SetRequestTimeout } from "../src/common/decorators/set-request-timeout.decorator";
import { GatewayModule } from "../src/common/gateway.module";
import { loadEnvironment } from "../src/config/environment";

class EchoDto {
  @IsString()
  value!: string;
}

@Controller({ path: "gateway-probe", version: "1" })
class GatewayProbeController {
  @Get("ok")
  ok(): { ok: true } {
    return { ok: true };
  }

  @Post("echo")
  echo(@Body() body: EchoDto): EchoDto {
    return body;
  }

  @Get("failure")
  failure(): never {
    throw new Error("private failure detail");
  }

  @Get("slow")
  @SetRequestTimeout(10)
  async slow(): Promise<{ ok: true }> {
    await new Promise((resolve) => setTimeout(resolve, 40));
    return { ok: true };
  }

  @Get("limited")
  limited(): { ok: true } {
    return { ok: true };
  }

  @Get("large")
  large(): { value: string } {
    return { value: "x".repeat(4_096) };
  }

  @Get("unlimited")
  @SkipThrottle()
  unlimited(): { ok: true } {
    return { ok: true };
  }
}

@Module({ imports: [GatewayModule], controllers: [GatewayProbeController] })
class GatewayTestModule {}

describe("GW request pipeline", () => {
  let app: INestApplication;

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@localhost:5432/test",
      CORS_ORIGINS: "https://console.example.test",
      REQUEST_BODY_LIMIT: "1kb",
      REQUEST_TIMEOUT_MS: "1000",
      RATE_LIMIT_TTL_MS: "60000",
      RATE_LIMIT_MAX: "100",
      TRUST_PROXY_HOPS: "1",
      LOG_LEVEL: "error",
    });

    const module = await Test.createTestingModule({
      imports: [GatewayTestModule],
    }).compile();
    app = module.createNestApplication({ bodyParser: false });
    configureApplication(app, loadEnvironment());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("accepts configured CORS preflight and rejects an unconfigured origin", async () => {
    const allowed = await request(app.getHttpServer())
      .options("/api/v1/gateway-probe/ok")
      .set("Origin", "https://console.example.test")
      .set("Access-Control-Request-Method", "GET")
      .expect(204);
    expect(allowed.headers["access-control-allow-origin"]).toBe(
      "https://console.example.test",
    );

    const forbidden = await request(app.getHttpServer())
      .options("/api/v1/gateway-probe/ok")
      .set("Origin", "https://evil.example.test")
      .set("Access-Control-Request-Method", "GET")
      .expect(204);
    expect(forbidden.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("returns and preserves a safe request id", async () => {
    const response = await request(app.getHttpServer())
      .get("/api/v1/gateway-probe/ok")
      .set("X-Request-Id", "gateway-test-123")
      .expect(200);

    expect(response.headers["x-request-id"]).toBe("gateway-test-123");
    expect(response.headers["x-correlation-id"]).toBe("gateway-test-123");
  });

  it("rejects unknown DTO fields and oversized JSON", async () => {
    const invalid = await request(app.getHttpServer())
      .post("/api/v1/gateway-probe/echo")
      .send({ value: "ok", unexpected: true })
      .expect(400);
    expect(invalid.body.error.code).toBe("BAD_REQUEST");

    await request(app.getHttpServer())
      .post("/api/v1/gateway-probe/echo")
      .send({ value: "x".repeat(2_048) })
      .expect(413);
  });

  it("hides internal errors behind the stable REST error contract", async () => {
    const response = await request(app.getHttpServer())
      .get("/api/v1/gateway-probe/failure")
      .expect(500);

    expect(response.body.error).toEqual(
      expect.objectContaining({
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      }),
    );
    expect(JSON.stringify(response.body)).not.toContain(
      "private failure detail",
    );
  });

  it("times out slow handlers", async () => {
    const response = await request(app.getHttpServer())
      .get("/api/v1/gateway-probe/slow")
      .expect(408);
    expect(response.body.error.code).toBe("REQUEST_TIMEOUT");
  });

  it("returns 429 and Retry-After after the per-IP limit", async () => {
    for (let index = 0; index < 99; index += 1) {
      await request(app.getHttpServer())
        .get("/api/v1/gateway-probe/limited")
        .set("X-Forwarded-For", "203.0.113.7")
        .expect(200);
    }
    await request(app.getHttpServer())
      .get("/api/v1/gateway-probe/ok")
      .set("X-Forwarded-For", "203.0.113.7")
      .expect(200);
    const blocked = await request(app.getHttpServer())
      .get("/api/v1/gateway-probe/limited")
      .set("X-Forwarded-For", "203.0.113.7")
      .expect(429);

    expect(blocked.headers["retry-after"]).toBeDefined();
    expect(blocked.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
  });

  it("allows explicitly skipped routes beyond the global limit", async () => {
    for (let index = 0; index < 4; index += 1) {
      await request(app.getHttpServer())
        .get("/api/v1/gateway-probe/unlimited")
        .expect(200);
    }
  });

  it("serves Swagger outside production", async () => {
    await request(app.getHttpServer())
      .get("/docs")
      .expect(200)
      .expect("Content-Type", /html/);
  });

  it("compresses eligible responses", async () => {
    const response = await request(app.getHttpServer())
      .get("/api/v1/gateway-probe/large")
      .set("Accept-Encoding", "gzip")
      .buffer(false)
      .expect(200);
    expect(response.headers["content-encoding"]).toBe("gzip");
  });

  it("does not compress event-stream requests", async () => {
    const response = await request(app.getHttpServer())
      .get("/api/v1/gateway-probe/large")
      .set("Accept", "text/event-stream")
      .set("Accept-Encoding", "gzip")
      .expect(200);
    expect(response.headers["content-encoding"]).toBeUndefined();
  });
});
