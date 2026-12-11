import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { authApi } from '../api/endpoints';
import {
  isJwtExpired,
  refreshGuestToken,
  setAuthInvalidatedHandler,
  tokenStore,
} from '../api/client';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [authModalState, setAuthModalState] = useState({
    open: false,
    reason: '',
  });
  const pendingActionRef = useRef(null);

  const ensureGuestSession = useCallback(async () => {
    const guest = tokenStore.getGuestToken();
    if (!guest || isJwtExpired(guest)) {
      await refreshGuestToken();
    }
  }, []);

  const bootstrap = useCallback(async () => {
    setBootstrapping(true);
    try {
      if (tokenStore.getAccessToken()) {
        const data = await authApi.getMe();
        setUser(data.user);
      } else {
        setUser(null);
        await ensureGuestSession();
      }
    } catch (error) {
      if (error.status !== 401 && error.status !== 403 && tokenStore.getAccessToken()) return;
      tokenStore.clearUserTokens();
      setUser(null);
      try {
        await ensureGuestSession();
      } catch {
        // Backend offline; UI handles retry gracefully
      }
    } finally {
      setBootstrapping(false);
    }
  }, [ensureGuestSession]);

  useEffect(() => {
    bootstrap();
    setAuthInvalidatedHandler(() => {
      setUser(null);
      ensureGuestSession().catch(() => {});
    });
  }, [bootstrap, ensureGuestSession]);

  const openAuthModal = useCallback(({ reason = '', onVerified } = {}) => {
    pendingActionRef.current = typeof onVerified === 'function' ? onVerified : null;
    setAuthModalState({ open: true, reason });
  }, []);

  const closeAuthModal = useCallback(() => {
    pendingActionRef.current = null;
    setAuthModalState({ open: false, reason: '' });
  }, []);

  const completeVerification = useCallback((verifiedData) => {
    tokenStore.setUserTokens(verifiedData.accessToken, verifiedData.refreshToken);
    setUser(verifiedData.user);
  }, []);

  const finishAuthFlow = useCallback((finalUser) => {
    if (finalUser) {
      setUser(finalUser);
    }
    const callback = pendingActionRef.current;
    pendingActionRef.current = null;
    setAuthModalState({ open: false, reason: '' });
    if (callback) {
      callback(finalUser);
    }
  }, []);

  const logout = useCallback(async () => {
    const refreshToken = tokenStore.getRefreshToken();
    try {
      if (refreshToken) {
        await authApi.logout(refreshToken);
      }
    } catch {
      // Clear local session even if logout network call fails
    } finally {
      tokenStore.clearUserTokens();
      setUser(null);
      await ensureGuestSession().catch(() => {});
    }
  }, [ensureGuestSession]);

  return (
    <AuthContext.Provider
      value={{
        user,
        setUser,
        bootstrapping,
        isVerified: Boolean(user && user.emailVerified && user.phone && user.profileCompleted),
        isGuest: !user,
        authModalState,
        openAuthModal,
        closeAuthModal,
        completeVerification,
        finishAuthFlow,
        logout,
        refreshSession: bootstrap,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}

