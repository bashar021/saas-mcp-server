import { Environment, loadEnvironment } from "../src/config/environment";
import { resolveReplicaDatasource } from "../src/database/read-replica-prisma.service";

function baseEnvironment(overrides: Partial<Environment> = {}): Environment {
  return loadEnvironment({
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://app:password@localhost:5432/mcp",
    CORS_ORIGINS: "",
    ...Object.fromEntries(
      Object.entries(overrides).map(([key, value]) => [key, String(value)]),
    ),
  });
}

describe("resolveReplicaDatasource", () => {
  it("falls back to the primary URL when no replica is configured", () => {
    const result = resolveReplicaDatasource(baseEnvironment());

    expect(result.usingReplica).toBe(false);
    expect(result.url).toBe("postgresql://app:password@localhost:5432/mcp");
  });

  it("uses the replica URL when configured", () => {
    const result = resolveReplicaDatasource(
      baseEnvironment({
        DATABASE_REPLICA_URL:
          "postgresql://readonly:password@localhost:5432/mcp",
      }),
    );

    expect(result.usingReplica).toBe(true);
    expect(result.url).toBe(
      "postgresql://readonly:password@localhost:5432/mcp",
    );
  });
});
