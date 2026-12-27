"use client";

import { getFunctions, httpsCallable } from "firebase/functions";
import { firebaseApp } from "./firebase";
import type { MemorySong } from "./types";

export interface SongResult extends MemorySong {
  // Results without a preview are filtered out, so narrow it to required.
  previewUrl: string;
  trackId: number;
}

interface ItunesItem {
  trackId: number;
  trackName?: string;
  artistName?: string;
  artworkUrl100?: string;
  previewUrl?: string;
}

async function searchItunes(
  q: string,
  signal?: AbortSignal,
): Promise<SongResult[]> {
  const params = new URLSearchParams({
    term: q,
    media: "music",
    entity: "song",
    country: "TR",
    limit: "15",
  });
  const res = await fetch(`https://itunes.apple.com/search?${params}`, {
    signal,
  });
  if (!res.ok) throw new Error(`iTunes ${res.status}`);
  const data = (await res.json()) as { results?: ItunesItem[] };
  return (data.results ?? []).flatMap((r) =>
    r.previewUrl
      ? [
          {
            trackId: r.trackId,
            title: r.trackName ?? "",
            artist: r.artistName ?? "",
            artworkUrl: (r.artworkUrl100 ?? "").replace("100x100", "300x300"),
            previewUrl: r.previewUrl,
          },
        ]
      : [],
  );
}

/**
 * Searches songs with 30s previews; no Spotify account needed. Goes straight
 * to iTunes (no Cloud Function cold start) and uses the searchMusic function
 * only if the direct request fails.
 */
export async function searchMusic(
  query: string,
  signal?: AbortSignal,
): Promise<SongResult[]> {
  const q = query.trim();
  if (!q) return [];
  try {
    return await searchItunes(q, signal);
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  const fns = getFunctions(firebaseApp(), "europe-west1");
  const call = httpsCallable<{ query: string }, { results: SongResult[] }>(
    fns,
    "searchMusic",
  );
  const res = await call({ query: q });
  return res.data.results ?? [];
}
