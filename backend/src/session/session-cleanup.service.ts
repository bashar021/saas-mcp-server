import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { SessionService } from "./session.service";
import { AuthMetricsService } from "../auth/auth-metrics.service";

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/** Hourly retention cleanup without introducing a scheduler dependency. The
 * timer is unref'd so it never prevents graceful process shutdown. */
@Injectable()
export class SessionCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionCleanupService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly sessions: SessionService,
    private readonly metrics: AuthMetricsService,
  ) {}

  onModuleInit(): void {
    void this.updateActiveSessionsGauge();
    this.timer = setInterval(() => {
      void this.sessions
        .cleanupExpiredSessions()
        .then(async (count) => {
          if (count > 0) this.logger.log(`Removed ${count} retained sessions`);
          await this.updateActiveSessionsGauge();
        })
        .catch((error: unknown) => {
          this.logger.error("Session retention cleanup failed", error);
        });
    }, CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  private async updateActiveSessionsGauge(): Promise<void> {
    try {
      this.metrics.activeSessionsGauge.set(await this.sessions.countActive());
    } catch (error) {
      this.logger.error("Could not refresh active-session metric", error);
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
