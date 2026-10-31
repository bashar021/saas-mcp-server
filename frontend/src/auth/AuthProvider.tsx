import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, refreshSession, setAccessToken, setSessionEvents } from "../services/httpClient";
import { loginRequest, verifyMfa, verifyWebAuthn } from "../services/authService";
import type { LoginResult, MfaChallenge } from "../types/auth";

interface AuthContextValue {
  session: LoginResult | null; loading: boolean; challenge: MfaChallenge | null;
  signIn(email: string, password: string, rememberMe: boolean): Promise<boolean>;
  completeMfa(code: string, method: "totp" | "recovery"): Promise<void>;
  completeWebAuthn(assertion: unknown): Promise<void>; signOut(): Promise<void>;
}
const AuthContext = createContext<AuthContextValue | null>(null);
const isChallenge = (value: LoginResult | MfaChallenge): value is MfaChallenge => "mfaRequired" in value && value.mfaRequired;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<LoginResult | null>(null);
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const [loading, setLoading] = useState(true);
  const replaceSession = useCallback((next: LoginResult) => { setAccessToken(next.accessToken); setSession(next); setChallenge(null); }, []);
  const expire = useCallback(() => { setAccessToken(null); setSession(null); setChallenge(null); }, []);
  useEffect(() => { setSessionEvents({ refreshed: replaceSession, expired: expire }); return () => setSessionEvents(null); }, [replaceSession, expire]);
  useEffect(() => { let alive = true; void refreshSession().then((value) => { if (alive && value) replaceSession(value); }).finally(() => { if (alive) setLoading(false); }); return () => { alive = false; }; }, [replaceSession]);
  useEffect(() => {
    if (!session) return;
    const expiresAt = Date.parse(session.expiresAt); if (!Number.isFinite(expiresAt)) return;
    const timer = window.setTimeout(() => { void refreshSession().then((next) => next ? replaceSession(next) : expire()); }, Math.max(0, expiresAt - Date.now() - 60_000));
    return () => window.clearTimeout(timer);
  }, [session?.accessToken, session?.expiresAt, replaceSession, expire]);
  const signIn = useCallback(async (email: string, password: string, rememberMe: boolean) => {
    const outcome = await loginRequest(email, password, rememberMe);
    if (isChallenge(outcome)) { setChallenge(outcome); return false; }
    replaceSession(outcome); return true;
  }, [replaceSession]);
  const completeMfa = useCallback(async (code: string, method: "totp" | "recovery") => {
    if (!challenge) throw new Error("The sign-in challenge expired; please sign in again.");
    replaceSession(await verifyMfa(challenge.mfaToken, code, method));
  }, [challenge, replaceSession]);
  const completeWebAuthn = useCallback(async (assertion: unknown) => {
    if (!challenge) throw new Error("The sign-in challenge expired; please sign in again.");
    replaceSession(await verifyWebAuthn(challenge.mfaToken, assertion));
  }, [challenge, replaceSession]);
  const signOut = useCallback(async () => { try { await api.post("/auth/logout"); } finally { expire(); } }, [expire]);
  const value = useMemo(() => ({ session, loading, challenge, signIn, completeMfa, completeWebAuthn, signOut }), [session, loading, challenge, signIn, completeMfa, completeWebAuthn, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
export function useAuth() { const value = useContext(AuthContext); if (!value) throw new Error("useAuth must be used within AuthProvider"); return value; }
