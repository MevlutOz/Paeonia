"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { doc, setDoc } from "firebase/firestore";
import { useAuthUser } from "./useAuthUser";
import { firestore } from "./firebase";
import { clearAccessToken, login } from "./spotify/auth";
import {
  getServerSession,
  getSession,
  initSession,
  setSession,
  subscribeSession,
} from "./spotify/session";

export type { SpotifyAuthStatus } from "./spotify/session";

/**
 * Current user's Spotify connection. All callers share one session
 * (see spotify/session.ts), so the token is refreshed once, not per component.
 */
export function useSpotifyAuth() {
  const { user, checked } = useAuthUser();
  const state = useSyncExternalStore(
    subscribeSession,
    getSession,
    getServerSession,
  );

  useEffect(() => {
    if (checked) initSession(user?.uid ?? null);
  }, [user, checked]);

  const startLogin = useCallback(() => {
    setSession({ status: "connecting", accessToken: null, error: null });
    login(window.location.pathname).catch((e) => {
      setSession({
        status: "error",
        accessToken: null,
        error: e instanceof Error ? e.message : "Spotify'a bağlanılamadı",
      });
    });
  }, []);

  const logout = useCallback(async () => {
    clearAccessToken();
    if (user) {
      await setDoc(
        doc(firestore(), "users", user.uid),
        { spotifyRefreshToken: null },
        { merge: true },
      );
    }
    setSession({ status: "disconnected", accessToken: null, error: null });
  }, [user]);

  return {
    status: state.status,
    accessToken: state.accessToken,
    error: state.error,
    login: startLogin,
    logout,
  };
}
