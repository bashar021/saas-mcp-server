import { IsEmail, IsEnum, IsOptional } from "class-validator";
import { MembershipRole } from "@prisma/client";

export class InviteMemberDto {
  @IsEmail()
  email!: string;

  @IsOptional()
  @IsEnum(MembershipRole)
  role?: MembershipRole;
}
