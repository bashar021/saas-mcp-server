import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  api,
  isMfaChallenge,
  loginRequest,
  refreshSession,
  setAccessToken,
  type LoginResult,
  type MfaChallenge,
} from "./api";

interface AuthContextValue {
  session: LoginResult | null;
  loading: boolean;
  challenge: MfaChallenge | null;
  signIn(
    email: string,
    password: string,
    rememberMe: boolean,
  ): Promise<boolean>;
  completeMfa(code: string, method: "totp" | "recovery"): Promise<void>;
  signOut(): Promise<void>;
  switchOrganization(organizationId: string): Promise<void>;
  replaceSession(session: LoginResult): void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<LoginResult | null>(null);
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const [loading, setLoading] = useState(true);

  const replaceSession = useCallback((next: LoginResult) => {
    setAccessToken(next.accessToken);
    setSession(next);
    setChallenge(null);
  }, []);

  useEffect(() => {
    let alive = true;
    void refreshSession()
      .then((value) => {
        if (!alive) return;
        if (value) replaceSession(value);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [replaceSession]);

  const signIn = useCallback(
    async (email: string, password: string, rememberMe: boolean) => {
      const outcome = await loginRequest(email, password, rememberMe);
      if (isMfaChallenge(outcome)) {
        setChallenge(outcome);
        return false;
      }
      replaceSession(outcome);
      return true;
    },
    [replaceSession],
  );

  const completeMfa = useCallback(
    async (code: string, method: "totp" | "recovery") => {
      if (!challenge)
        throw new Error("The sign-in challenge expired; please sign in again.");
      const result = await api.post<LoginResult>("/auth/mfa/verify", {
        mfaToken: challenge.mfaToken,
        method,
        code,
      });
      replaceSession(result);
    },
    [challenge, replaceSession],
  );

  const switchOrganization = useCallback(
    async (organizationId: string) => {
      if (!session) throw new Error("Sign in to switch organizations.");
      const result = await api.post<LoginResult | MfaChallenge>(
        `/organizations/${organizationId}/switch`,
      );
      if (isMfaChallenge(result)) {
        setChallenge(result);
        return;
      }
      replaceSession(result);
    },
    [replaceSession, session],
  );

  const signOut = useCallback(async () => {
    try {
      await api.post("/auth/logout");
    } finally {
      setAccessToken(null);
      setSession(null);
      setChallenge(null);
    }
  }, []);

  const value = useMemo(
    () => ({
      session,
      loading,
      challenge,
      signIn,
      completeMfa,
      signOut,
      switchOrganization,
      replaceSession,
    }),
    [
      session,
      loading,
      challenge,
      signIn,
      completeMfa,
      signOut,
      switchOrganization,
      replaceSession,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used within AuthProvider");
  return value;
}
