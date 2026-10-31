import { IsOptional, IsString, MaxLength } from "class-validator";

export class SuspendOrganizationDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  reason?: string;
}
