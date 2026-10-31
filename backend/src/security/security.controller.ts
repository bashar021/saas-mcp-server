import {
  Controller,
  Get,
  Header,
  NotFoundException,
  VERSION_NEUTRAL,
} from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { Public } from "../auth/decorators/public.decorator";
import { loadEnvironment } from "../config/environment";

@ApiExcludeController()
@Controller({ path: ".well-known", version: VERSION_NEUTRAL })
export class SecurityController {
  @Public()
  @Get("security.txt")
  @Header("Content-Type", "text/plain; charset=utf-8")
  getSecurityTxt(): string {
    const environment = loadEnvironment();
    if (!environment.SECURITY_CONTACT_EMAIL) throw new NotFoundException();
    const issuer = environment.JWT_ISSUER.replace(/\/$/, "");
    const expires = new Date(Date.now() + 365 * 24 * 60 * 60_000).toISOString();
    return [
      `Contact: mailto:${environment.SECURITY_CONTACT_EMAIL}`,
      "Preferred-Languages: en",
      `Canonical: ${issuer}/.well-known/security.txt`,
      `Expires: ${expires}`,
      "",
    ].join("\n");
  }
}
