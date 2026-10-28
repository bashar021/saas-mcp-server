import { Global, Module } from "@nestjs/common";
import { loadEnvironment } from "../config/environment";
import { metricsExtension } from "./extensions/metrics.extension";
import { createNPlusOneDetectorExtension } from "./extensions/n-plus-one-detector.extension";
import { softDeleteExtension } from "./extensions/soft-delete.extension";
import { PrismaService } from "./prisma.service";
import { ReadReplicaPrismaService } from "./read-replica-prisma.service";

/**
 * $extends() composition order (outermost to innermost):
 * n+1 detector (dev-only, counts raw calls) -> soft-delete (rewrites
 * args/where before the query runs) -> metrics (innermost, times the actual
 * query execution closest to the engine for accurate duration). See DB plan
 * section 5.
 */
function buildExtendedPrismaClient(): PrismaService {
  const environment = loadEnvironment();
  const instance = new PrismaService();
  const extended = instance
    .$extends(metricsExtension)
    .$extends(softDeleteExtension)
    .$extends(
      createNPlusOneDetectorExtension(environment.NODE_ENV === "production"),
    );
  // $extends returns a structurally-compatible client that is not a nominal
  // PrismaService instance (confirmed: shares the connection, preserves custom
  // methods and NestJS lifecycle hooks, fails `instanceof`). Nothing in this
  // codebase relies on `instanceof PrismaService`.
  return extended as unknown as PrismaService;
}

@Global()
@Module({
  providers: [
    { provide: PrismaService, useFactory: buildExtendedPrismaClient },
    ReadReplicaPrismaService,
  ],
  exports: [PrismaService, ReadReplicaPrismaService],
})
export class DatabaseModule {}
