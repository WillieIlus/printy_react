import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, setCsrfToken, type Me } from './api.js';

interface SessionState {
  me: Me | null;
  loading: boolean;
  refresh: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<Me>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }): JSX.Element {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const next = await api<Me>('/auth/me');
      setCsrfToken(next.csrf_token ?? null);
      setMe(next);
    } catch {
      setCsrfToken(null);
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const signIn = useCallback(async (email: string, password: string) => {
    await api('/auth/sign-in', { body: { email, password } });
    const next = await api<Me>('/auth/me');
    setCsrfToken(next.csrf_token ?? null);
    setMe(next);
    return next;
  }, []);

  const signOut = useCallback(async () => {
    await api('/auth/sign-out', { body: {} });
    setCsrfToken(null);
    setMe(null);
  }, []);

  const value = useMemo<SessionState>(() => ({ me, loading, refresh, signIn, signOut }), [me, loading, refresh, signIn, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  const context = useContext(SessionContext);
  if (!context) throw new Error('useSession must be used inside SessionProvider');
  return context;
}

export function homeFor(role: string | undefined): string {
  switch (role) {
    case 'manager':
      return '/app/manager';
    case 'printer':
      return '/app/printer';
    case 'ops':
      return '/app/ops';
    case 'customer':
      return '/app/customer';
    default:
      return '/';
  }
}
