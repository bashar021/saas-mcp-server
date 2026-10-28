import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "isPublic";

/**
 * AUTH plan section 16 (Public Routes & Guard Bypass): marks a route or
 * controller as reachable without a verified access token. AuthGuard
 * checks this via Reflector before attempting JWT verification.
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(IS_PUBLIC_KEY, true);
