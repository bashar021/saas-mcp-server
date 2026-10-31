import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Request } from "express";
import { IpSecurityService } from "./ip-security.service";

const DB_INDEPENDENT_PATHS = [
  "/health/live",
  "/health/ready",
  "/.well-known/jwks.json",
  "/.well-known/security.txt",
  "/.well-known/openid-configuration",
  "/docs",
  "/docs-json",
];

@Injectable()
export class IpSecurityGuard implements CanActivate {
  constructor(private readonly ipSecurity: IpSecurityService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (
      DB_INDEPENDENT_PATHS.some(
        (path) => request.path === path || request.path.startsWith(`${path}/`),
      )
    )
      return true;
    try {
      await this.ipSecurity.enforceRequest(request);
      return true;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      throw error;
    }
  }
}
