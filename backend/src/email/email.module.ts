import { Module } from "@nestjs/common";
import { JobsModule } from "../jobs/jobs.module";
import {
  EmailDeliveryService,
  EmailJobRegistration,
} from "./email-delivery.service";

@Module({
  imports: [JobsModule],
  providers: [EmailDeliveryService, EmailJobRegistration],
  exports: [EmailDeliveryService],
})
export class EmailModule {}
