"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSpotifyAuth } from "./useSpotifyAuth";
import {
  createPlayer,
  loadSdk,
  startPlayback,
  transferPlayback,
  type SpotifyPlayer,
} from "./spotify/player";
import { getValidToken } from "./spotify/session";

const READY_TIMEOUT_MS = 10_000;
const AUDIBLE_TIMEOUT_MS = 4_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface PlayerCtx {
  ready: boolean;
  deviceId: string | null;
  error: string | null;
  notPremium: boolean;
  play: (trackUri: string, positionMs: number) => Promise<void>;
  pause: () => Promise<void>;
  seek: (positionMs: number) => Promise<void>;
  getPosition: () => Promise<number | null>;
  activateElement: () => void;
}

/**
 * Singleton wrapper around the Spotify Web Playback SDK. Mounted once at the
 * app root so the SDK loads and connects as soon as the user has a Spotify
 * refresh token — by the time they open a memory page, the player is ready
 * and pre-warmed. Previously each consumer created its own player instance,
 * causing 1–2s of "waiting for SDK + connect + transfer" on every memory open.
 */

interface State {
  ready: boolean;
  deviceId: string | null;
  error: string | null;
  notPremium: boolean;
}

const Ctx = createContext<PlayerCtx | null>(null);

export function SpotifyPlayerProvider({ children }: { children: ReactNode }) {
  const { status } = useSpotifyAuth();

  const [state, setState] = useState<State>({
    ready: false,
    deviceId: null,
    error: null,
    notPremium: false,
  });
  const playerRef = useRef<SpotifyPlayer | null>(null);
  const deviceIdRef = useRef<string | null>(null);
  const readyPromiseRef = useRef<Promise<void> | null>(null);
  const readyResolveRef = useRef<(() => void) | null>(null);
  const readyRejectRef = useRef<((e: Error) => void) | null>(null);
  // Bekleyen/süren ısınma transferi; play() ile yarışıp şarkıyı durdurmasın.
  const transferRef = useRef<Promise<void> | null>(null);
  const waitingPlaysRef = useRef(0);
  // Çalıcıda yüklü parça. Spotify bölgeye göre başka bir URI'ye yönlendirebilir,
  // o yüzden istenen ve gerçek URI ayrı tutulur.
  const loadedRef = useRef<{ requested: string; actual: string } | null>(null);

  function resetReady() {
    const p = new Promise<void>((resolve, reject) => {
      readyResolveRef.current = resolve;
      readyRejectRef.current = reject;
    });
    p.catch(() => {
      /* bekleyen yoksa unhandled rejection olmasın */
    });
    readyPromiseRef.current = p;
  }

  // SDK script'ini token beklerken paralel indir.
  useEffect(() => {
    if (status === "loading") void loadSdk().catch(() => {});
  }, [status]);

  useEffect(() => {
    if (status !== "connected") {
      setState({ ready: false, deviceId: null, error: null, notPremium: false });
      readyPromiseRef.current = null;
      readyResolveRef.current = null;
      readyRejectRef.current = null;
      return;
    }

    resetReady();

    let disposed = false;
    let player: SpotifyPlayer | null = null;

    (async () => {
      try {
        player = await createPlayer(() => getValidToken());
        if (disposed) {
          player.disconnect();
          return;
        }
        playerRef.current = player;

        player.addListener("ready", (data) => {
          const d = data as { device_id: string };
          deviceIdRef.current = d.device_id;
          setState({
            ready: true,
            deviceId: d.device_id,
            error: null,
            notPremium: false,
          });
          // Pre-warm: silently transfer so Spotify treats us as active device.
          // Skipped when a play is already queued — that call activates us.
          if (waitingPlaysRef.current === 0) {
            transferRef.current = getValidToken()
              .then((token) =>
                token
                  ? transferPlayback({
                      accessToken: token,
                      deviceId: d.device_id,
                    })
                  : undefined,
              )
              .catch(() => {
                /* play() has a 404 fallback */
              });
          }
          readyResolveRef.current?.();
        });
        player.addListener("not_ready", () => {
          deviceIdRef.current = null;
          loadedRef.current = null;
          resetReady();
          setState((s) => ({ ...s, ready: false, deviceId: null }));
        });
        player.addListener("initialization_error", (data) => {
          const d = data as { message: string };
          setState((s) => ({ ...s, error: d.message }));
          readyRejectRef.current?.(new Error(d.message));
        });
        player.addListener("authentication_error", (data) => {
          const d = data as { message: string };
          setState((s) => ({ ...s, error: `Auth: ${d.message}` }));
          readyRejectRef.current?.(new Error(d.message));
        });
        player.addListener("account_error", () => {
          setState((s) => ({ ...s, notPremium: true }));
          readyRejectRef.current?.(new Error("Premium gerekli"));
        });
        player.addListener("playback_error", (data) => {
          const d = data as { message: string };
          setState((s) => ({ ...s, error: d.message }));
        });
      } catch (e) {
        if (!disposed) {
          const err = e instanceof Error ? e : new Error("Player hatası");
          setState((s) => ({ ...s, error: err.message }));
          readyRejectRef.current?.(err);
        }
      }
    })();

    return () => {
      disposed = true;
      if (player) {
        try {
          player.disconnect();
        } catch {
          /* ignore */
        }
      }
      playerRef.current = null;
      deviceIdRef.current = null;
      loadedRef.current = null;
      transferRef.current = null;
    };
  }, [status]);

  async function waitReady(): Promise<void> {
    if (!readyPromiseRef.current)
      throw new Error("Spotify bağlantısı yok");
    waitingPlaysRef.current += 1;
    let timer: number | undefined;
    try {
      await Promise.race([
        readyPromiseRef.current,
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(
            () => reject(new Error("Spotify çalıcısı yanıt vermedi")),
            READY_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      window.clearTimeout(timer);
      waitingPlaysRef.current -= 1;
    }
  }

  /** Resolves once the requested track is really playing on this device. */
  async function waitAudible(
    sdk: SpotifyPlayer,
    trackUri: string,
    previousUri: string | null,
  ): Promise<void> {
    const deadline = Date.now() + AUDIBLE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const cs = await sdk.getCurrentState();
      const uri = cs?.track_window?.current_track?.uri;
      if (cs && uri && !cs.paused && (uri === trackUri || uri !== previousUri)) {
        loadedRef.current = { requested: trackUri, actual: uri };
        return;
      }
      await sleep(80);
    }
    throw new Error("Ses başlamadı, tekrar dokun");
  }

  async function play(trackUri: string, positionMs: number): Promise<void> {
    await waitReady();
    const deviceId = deviceIdRef.current;
    const sdk = playerRef.current;
    if (!deviceId || !sdk) throw new Error("Player hazır değil");

    // Fast path: same URI already loaded → SDK seek + resume (no REST).
    let previousUri: string | null = null;
    try {
      const cs = await sdk.getCurrentState();
      previousUri = cs?.track_window?.current_track?.uri ?? null;
      const loaded = loadedRef.current;
      if (
        cs &&
        (previousUri === trackUri ||
          (loaded?.requested === trackUri && loaded.actual === previousUri))
      ) {
        loadedRef.current = { requested: trackUri, actual: previousUri! };
        await sdk.seek(positionMs);
        if (cs.paused) await sdk.resume();
        return;
      }
    } catch {
      /* fall through to slow path */
    }

    loadedRef.current = null;
    await transferRef.current;
    transferRef.current = null;

    const token = await getValidToken();
    if (!token) throw new Error("Spotify bağlantısı yok");
    const doPlay = (accessToken = token) =>
      startPlayback({ accessToken, deviceId, trackUri, positionMs });

    try {
      await doPlay();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/\b404\b/.test(msg) || /NO_ACTIVE_DEVICE/.test(msg)) {
        await transferPlayback({ accessToken: token, deviceId });
        await sleep(200);
        await doPlay();
      } else if (/failed 401\b/.test(msg)) {
        const fresh = await getValidToken(true);
        if (!fresh) throw new Error("Spotify bağlantısı yok");
        await doPlay(fresh);
      } else {
        throw e;
      }
    }
    await waitAudible(sdk, trackUri, previousUri);
    setState((s) => (s.error ? { ...s, error: null } : s));
  }

  function activateElement(): void {
    const sdk = playerRef.current;
    if (sdk?.activateElement) {
      void sdk.activateElement().catch(() => {
        /* ignore */
      });
    }
  }

  async function pause(): Promise<void> {
    await playerRef.current?.pause();
  }

  async function seek(positionMs: number): Promise<void> {
    await playerRef.current?.seek(positionMs);
  }

  async function getPosition(): Promise<number | null> {
    const s = await playerRef.current?.getCurrentState();
    // Parça değişirken SDK kısa süre önceki şarkının konumunu bildirir.
    if (!s || s.track_window?.current_track?.uri !== loadedRef.current?.actual)
      return null;
    return s.position;
  }

  const value: PlayerCtx = {
    ready: state.ready,
    deviceId: state.deviceId,
    error: state.error,
    notPremium: state.notPremium,
    play,
    pause,
    seek,
    getPosition,
    activateElement,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Returns the shared Spotify player. Must be used under SpotifyPlayerProvider. */
export function useSpotifyPlayer(): PlayerCtx {
  const ctx = useContext(Ctx);
  if (!ctx) {
    throw new Error(
      "useSpotifyPlayer() must be used inside <SpotifyPlayerProvider>",
    );
  }
  return ctx;
}
