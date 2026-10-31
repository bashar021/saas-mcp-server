import { BackendServiceStatus } from "@prisma/client";
import { IsEnum } from "class-validator";

export class UpdateBackendStatusDto {
  @IsEnum(BackendServiceStatus)
  status!: BackendServiceStatus;
}
