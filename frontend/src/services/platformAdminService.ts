import { api } from "./httpClient";

export interface PlatformOverview {
  organizations: Record<string, number>;
  users: Record<string, number>;
  activePlanDistribution: Record<string, number>;
}
export interface OrganizationRow {
  id: string; name: string; slug: string; plan: string; status: string; createdAt: string;
}
export interface OrganizationPage { data: OrganizationRow[]; total: number; limit: number; offset: number; hasMore: boolean }
export interface OrganizationDetails extends OrganizationRow {
  updatedAt: string; counts: { memberships: number; tools: number; activeBackends: number };
}
export interface PrivacyRequest {
  id: string; userId: string; type: string; status: string; dueAt: string; createdAt: string; assignedTo: string | null;
}
export interface AdminAuditEvent {
  id: string; action: string; targetType: string; targetId: string | null; metadata: unknown; createdAt: string;
}
export const platformAdminService = {
  overview: () => api.get<PlatformOverview>("/platform/overview"),
  organizations: (q = "", limit = 25, offset = 0) => {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    const term = q.trim();
    if (term) params.set("q", term);
    return api.get<OrganizationPage>(`/platform/organizations?${params.toString()}`);
  },
  organization: (id: string) => api.get<OrganizationDetails>(`/platform/organizations/${id}`),
  privacyRequests: (id: string) => api.get<PrivacyRequest[]>(`/platform/organizations/${id}/privacy-requests`),
  updatePrivacyRequest: (organizationId: string, requestId: string, body: { status: string; identityVerified?: boolean; reason?: string; resolutionNotes?: string }) => api.patch<PrivacyRequest>(`/platform/organizations/${organizationId}/privacy-requests/${requestId}`, body),
  audit: () => api.get<AdminAuditEvent[]>("/platform/audit"),
};
