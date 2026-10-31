import { Global, Module } from "@nestjs/common";
import { RedisModule } from "../redis/redis.module";
import { BackgroundJobsService } from "./background-jobs.service";
import { JobHandlerRegistry } from "./job-handler.registry";
import { OutboxService } from "./outbox.service";

@Global()
@Module({
  imports: [RedisModule],
  providers: [OutboxService, JobHandlerRegistry, BackgroundJobsService],
  exports: [OutboxService, JobHandlerRegistry],
})
export class JobsModule {}
