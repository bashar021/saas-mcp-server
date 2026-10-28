import { IsOptional, IsString, MinLength } from "class-validator";

export class SetPasswordDto {
  @IsOptional()
  @IsString()
  currentPassword?: string;

  @IsString()
  @MinLength(8)
  newPassword!: string;
}
