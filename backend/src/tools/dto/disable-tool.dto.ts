import { IsString, Length } from "class-validator";

export class DisableToolDto {
  @IsString()
  @Length(1, 500)
  reason!: string;
}
