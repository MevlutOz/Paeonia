/**
 * Thin REST wrapper over the Spotify Web API. Token comes from the shared session.
 * Spec: docs/superpowers/specs/2026-05-24-anilar-sarki-trim-design.md §5.1
 */

import { getValidToken } from "./session";

const API = "https://api.spotify.com/v1";

export interface SpotifyTrack {
  id: string;
  uri: string;             // "spotify:track:..."
  name: string;
  artists: { name: string }[];
  album: { images: { url: string; height: number; width: number }[] };
  duration_ms: number;
  is_playable?: boolean;
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const request = (token: string | null) => {
    if (!token) throw new Error("Spotify bağlantısı yok");
    return fetch(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
  };
  let res = await request(await getValidToken());
  if (res.status === 401) res = await request(await getValidToken(true));
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Spotify API ${res.status}: ${txt}`);
  }
  return (await res.json()) as T;
}

export async function searchTracks(
  query: string,
  signal?: AbortSignal,
): Promise<SpotifyTrack[]> {
  const q = query.trim();
  if (!q) return [];
  // Spotify caps search at 10 per page (default 5) since February 2026.
  const params = new URLSearchParams({ q, type: "track", limit: "10" });
  const data = await get<{ tracks: { items: SpotifyTrack[] } }>(
    `/search?${params.toString()}`,
    signal,
  );
  return data.tracks?.items ?? [];
}

export async function getTrack(
  trackId: string,
): Promise<SpotifyTrack> {
  return await get<SpotifyTrack>(`/tracks/${trackId}`);
}

/** Pick a mid-sized artwork (~300×300) from a track's album images. */
export function pickArtwork(track: SpotifyTrack): string {
  const imgs = track.album.images ?? [];
  if (imgs.length === 0) return "";
  // Spotify returns images sorted largest first; we want middle (~300x300).
  return imgs[Math.min(1, imgs.length - 1)].url;
}
