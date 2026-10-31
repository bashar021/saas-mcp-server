import { IsIn, IsInt, IsString, Min } from "class-validator";

export class RollbackToolDto {
  @IsInt()
  @Min(1)
  version!: number;

  @IsString()
  @IsIn(["incident_response", "bad_release", "policy_change", "other"])
  reason!: string;
}
