import { api } from "./httpClient";

export interface OperatorAuditEvent {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: unknown;
  createdAt: string;
}

export const operatorService = {
  overview: () => api.get<{ workspaces: Record<string, number>; users: Record<string, number> }>("/operator/overview"),
  audit: () => api.get<OperatorAuditEvent[]>("/operator/audit"),
};
