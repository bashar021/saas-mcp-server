import { IsString, Length } from "class-validator";

export class CreateBackendServiceDto {
  @IsString()
  @Length(1, 120)
  name!: string;

  @IsString()
  @Length(1, 2048)
  baseUrl!: string;
}
