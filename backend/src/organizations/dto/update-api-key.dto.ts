import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  Length,
} from "class-validator";

export class UpdateOrganizationApiKeyDto {
  @IsOptional()
  @IsString()
  @Length(1, 100)
  name?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  permissions?: string[];
}
