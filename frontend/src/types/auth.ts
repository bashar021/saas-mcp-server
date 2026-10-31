export type MembershipRole = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";
export interface SessionUser { id: string; name: string; email: string }
export interface LoginResult {
  accessToken: string;
  expiresAt: string;
  user: SessionUser;
  organization: { id: string; name: string; slug: string; role: MembershipRole };
}
export interface MfaChallenge { mfaRequired: true; mfaToken: string; methods: ("totp" | "webauthn" | "recovery")[] }
