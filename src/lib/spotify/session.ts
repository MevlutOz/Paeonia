"use client";

/**
 * Tek, paylaşılan Spotify oturumu. Bütün bileşenler aynı token'ı buradan okur.
 *
 * PKCE refresh token'ları her yenilemede değişir ve eskisi geçersiz olur; bu
 * yüzden yenileme tek seferde bir kez (sekmeler arasında navigator.locks ile)
 * yapılır. Refresh token'ın ömrü 180 gündür, sonra kullanıcı yeniden bağlanır.
 */

import { doc, getDoc, setDoc } from "firebase/firestore";
import { firestore } from "../firebase";
import {
  SpotifyAuthError,
  cacheAccessToken,
  clearAccessToken,
  readAccessToken,
  refresh,
} from "./auth";

export type SpotifyAuthStatus =
  | "loading"
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

export interface SpotifySession {
  status: SpotifyAuthStatus;
  accessToken: string | null;
  error: string | null;
}

const INITIAL: SpotifySession = {
  status: "loading",
  accessToken: null,
  error: null,
};
const RECONNECT_MESSAGE = "Spotify bağlantının süresi dolmuş, yeniden bağlan.";

let state: SpotifySession = INITIAL;
let uid: string | null = null;
let inflight: Promise<string | null> | null = null;
const listeners = new Set<() => void>();

export function setSession(next: SpotifySession): void {
  state = next;
  listeners.forEach((l) => l());
}

export function getSession(): SpotifySession {
  return state;
}

export function getServerSession(): SpotifySession {
  return INITIAL;
}

export function subscribeSession(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function userDoc(id: string) {
  return doc(firestore(), "users", id);
}

async function readRefreshToken(id: string): Promise<string | null> {
  const snap = await getDoc(userDoc(id));
  return (snap.data()?.spotifyRefreshToken as string | undefined) ?? null;
}

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request("spotify-token-refresh", fn) as Promise<T>;
  }
  return fn();
}

async function refreshFor(id: string): Promise<string | null> {
  return withLock(async () => {
    let stored = await readRefreshToken(id);
    if (!stored) return null;

    let tokens;
    try {
      tokens = await refresh(stored);
    } catch (e) {
      if (!(e instanceof SpotifyAuthError) || e.code !== "invalid_grant") throw e;
      // Başka bir cihaz token'ı az önce yenilemiş olabilir: yenisini dene.
      const latest = await readRefreshToken(id);
      if (!latest || latest === stored) throw e;
      stored = latest;
      tokens = await refresh(latest);
    }
    if (tokens.refresh_token && tokens.refresh_token !== stored) {
      await setDoc(
        userDoc(id),
        { spotifyRefreshToken: tokens.refresh_token },
        { merge: true },
      );
    }
    if (uid === id) cacheAccessToken(tokens.access_token, tokens.expires_in);
    return tokens.access_token;
  });
}

/**
 * Geçerli bir access token döner; süresi dolmak üzereyse yeniler. `force`,
 * Spotify 401 döndüğünde önbelleği atlar. Bağlantı yoksa null döner.
 */
export async function getValidToken(force = false): Promise<string | null> {
  if (!uid) return null;
  if (!force) {
    const cached = readAccessToken();
    if (cached) return cached;
  }
  if (inflight) return inflight;

  const id = uid;
  const run = (async () => {
    try {
      const token = await refreshFor(id);
      if (uid !== id) return null;
      setSession({
        status: token ? "connected" : "disconnected",
        accessToken: token,
        error: null,
      });
      return token;
    } catch (e) {
      if (uid !== id) return null;
      if (e instanceof SpotifyAuthError && e.code === "invalid_grant") {
        clearAccessToken();
        setSession({
          status: "disconnected",
          accessToken: null,
          error: RECONNECT_MESSAGE,
        });
        return null;
      }
      // Ağ hatası gibi geçici sorunlar: açık oturumu düşürme.
      if (state.status !== "connected") {
        setSession({
          status: "error",
          accessToken: null,
          error: "Spotify'a şu an ulaşılamıyor.",
        });
      }
      throw e;
    }
  })();
  inflight = run;
  try {
    return await run;
  } finally {
    if (inflight === run) inflight = null;
  }
}

/** Oturumu kullanıcı başına bir kez başlatır. Tekrar çağrılması zararsızdır. */
export function initSession(nextUid: string | null): void {
  if (nextUid === uid && state.status !== "loading") return;
  if (nextUid !== uid) {
    // Başka hesaba geçildiyse eski hesabın token'ı kullanılmasın.
    if (uid) clearAccessToken();
    uid = nextUid;
    inflight = null;
  }
  if (!uid) {
    setSession({ status: "disconnected", accessToken: null, error: null });
    return;
  }
  const cached = readAccessToken();
  if (cached) {
    setSession({ status: "connected", accessToken: cached, error: null });
    return;
  }
  void getValidToken().catch(() => {
    /* durum setSession ile yansıtıldı */
  });
}
