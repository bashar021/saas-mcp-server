import { Injectable } from "@nestjs/common";
import { RedisService } from "./redis.service";

@Injectable()
export class RedisHealthService {
  constructor(private readonly redis: RedisService) {}

  async readiness(): Promise<{
    configured: boolean;
    status: "ok" | "disabled" | "unavailable";
  }> {
    if (!this.redis.enabled) return { configured: false, status: "disabled" };
    return {
      configured: true,
      status: (await this.redis.ping()) ? "ok" : "unavailable",
    };
  }
}
