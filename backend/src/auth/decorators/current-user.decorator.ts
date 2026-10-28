import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import type { AuthenticatedUser } from "../interfaces/authenticated-user.interface";

/**
 * AUTH plan section 15. Extracts the principal AuthGuard attached to
 * `request.user`. Public routes have no guaranteed `request.user` — callers
 * on a `@Public()` route must treat the result as possibly `undefined`.
 */
export const CurrentUser = createParamDecorator(
  (
    field: keyof AuthenticatedUser | undefined,
    context: ExecutionContext,
  ):
    | AuthenticatedUser
    | AuthenticatedUser[keyof AuthenticatedUser]
    | undefined => {
    const request = context.switchToHttp().getRequest<Request>();
    const user = request.user;
    if (!user) return undefined;
    return field ? user[field] : user;
  },
);
