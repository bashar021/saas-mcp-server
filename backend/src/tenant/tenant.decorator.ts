import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import {
  TenantContextError,
  type TenantContext,
} from "../database/tenant-context.store";

export const Tenant = createParamDecorator(
  (field: keyof TenantContext | undefined, context: ExecutionContext) => {
    const request = context.switchToHttp().getRequest<Request>();
    const tenant = request.tenantContext;
    if (!tenant) {
      throw new TenantContextError(
        "Tenant context is required on this endpoint.",
      );
    }
    return field ? tenant[field] : tenant;
  },
);
