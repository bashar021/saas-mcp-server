import { MembershipRole } from "@prisma/client";
import { IsBoolean, IsEnum } from "class-validator";

export class ToolAccessPolicyDto {
  @IsEnum(MembershipRole)
  role!: MembershipRole;

  @IsBoolean()
  canExecute!: boolean;
}
