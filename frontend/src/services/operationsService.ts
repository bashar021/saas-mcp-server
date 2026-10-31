import { apiBaseUrl } from "./httpClient";

export interface ReadinessReport {
  status: "ok";
  checks: {
    database: {
      status: "ok";
      latencyMs: number;
      pool: { active: number; idle: number; idleInTransaction: number; total: number };
      replicationLagSeconds: number | null;
    };
    redis?: { status: "ok" | "unavailable" };
  };
}

export async function getReadiness(): Promise<ReadinessReport> {
  const base = apiBaseUrl();
  const endpoint = /^https?:\/\//i.test(base)
    ? `${new URL(base).origin}/health/ready`
    : "/health/ready";
  const response = await fetch(endpoint, { credentials: "include" });
  if (!response.ok) throw new Error(`Readiness check failed (${response.status})`);
  return response.json() as Promise<ReadinessReport>;
}
