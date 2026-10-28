import { Global, Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { TenantContextInterceptor } from "./tenant-context.interceptor";
import { TenantContextService } from "./tenant-context.service";

@Global()
@Module({
  providers: [
    TenantContextService,
    TenantContextInterceptor,
    { provide: APP_INTERCEPTOR, useExisting: TenantContextInterceptor },
  ],
  exports: [TenantContextInterceptor, TenantContextService],
})
export class TenantModule {}
