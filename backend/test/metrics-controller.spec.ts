import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { MetricsController } from "../src/observability/metrics/metrics.controller";
import { MetricsScrapeGuard } from "../src/observability/metrics/metrics-scrape.guard";
import { MetricsService } from "../src/observability/metrics/metrics.service";

describe("MetricsController", () => {
  let app: INestApplication;
  const token = "test-metrics-scrape-token-0123456789";

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://test:test@localhost:5432/test",
      METRICS_SCRAPE_TOKEN: token,
    });

    const module = await Test.createTestingModule({
      controllers: [MetricsController],
      providers: [MetricsService, MetricsScrapeGuard],
    }).compile();
    app = module.createNestApplication();
    // Nest calls MetricsService.onModuleInit() itself during app.init() —
    // calling it a second time here would register prom-client's default
    // metrics twice on the same registry and throw.
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("rejects a request without the scrape token", async () => {
    await request(app.getHttpServer()).get("/metrics").expect(401);
  });

  it("rejects a request with the wrong scrape token", async () => {
    await request(app.getHttpServer())
      .get("/metrics")
      .set("Authorization", "Bearer wrong-token")
      .expect(401);
  });

  it("returns Prometheus exposition format for a valid token", async () => {
    const response = await request(app.getHttpServer())
      .get("/metrics")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.headers["content-type"]).toContain("text/plain");
    expect(response.text).toContain("# HELP");
    expect(response.text).toMatch(/mcp_process_/);
  });
});
