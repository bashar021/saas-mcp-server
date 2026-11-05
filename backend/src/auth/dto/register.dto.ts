import { IsEmail, IsString, Length, Matches, MinLength } from "class-validator";

export class RegisterDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  password!: string;

  @IsString()
  @Length(1, 100)
  @Matches(/\S/)
  name!: string;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/i)
  invitationToken!: string;
}
