import { api } from "./httpClient";

export interface MfaStatus {
  enabled: boolean;
  devices: Array<{ id: string; type: string; name: string; verified: boolean; lastUsedAt: string | null }>;
}
export interface TotpSetup { deviceId: string; secret: string; otpauthUri: string }
export interface TotpSetupResult { recoveryCodes: string[] }

export const mfaService = {
  status: () => api.get<MfaStatus>("/auth/mfa/status"),
  beginTotpSetup: () => api.post<TotpSetup>("/auth/mfa/totp/setup"),
  confirmTotpSetup: (deviceId: string, code: string) =>
    api.post<TotpSetupResult>("/auth/mfa/totp/setup/verify", { deviceId, code }),
};
