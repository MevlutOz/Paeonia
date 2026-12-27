"use client";

import { useEffect, useRef, useState } from "react";
import type { MemorySong } from "@/lib/types";
import { useSpotifyAuth } from "@/lib/useSpotifyAuth";
import { pickArtwork, searchTracks, type SpotifyTrack } from "@/lib/spotify/api";
import { searchMusic, type SongResult } from "@/lib/music";
import { useSpotifyPlayer } from "@/lib/SpotifyPlayerProvider";
import { PeonyIcon } from "./PeonyIcon";
import { SongTrimmer } from "./SongTrimmer";

interface Props {
  value: MemorySong | null;
  onChange: (song: MemorySong | null) => void;
}

type Result =
  | { kind: "spotify"; track: SpotifyTrack }
  | { kind: "itunes"; song: SongResult };

const SEARCH_DEBOUNCE_MS = 200;
/** İlk birkaç önizleme, dokunulduğunda anında çalsın diye önceden indirilir. */
const PRELOAD_COUNT = 4;

/**
 * Spotify bağlıysa tam şarkı aranır ve kırpılır. Bağlı değilse ya da Spotify
 * yanıt vermezse iTunes'un 30 saniyelik parçalarıyla ekleme yine çalışır.
 */
export function SongPicker({ value, onChange }: Props) {
  const { status, error: authError, login } = useSpotifyAuth();
  const player = useSpotifyPlayer();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [spotifyFailed, setSpotifyFailed] = useState(false);
  const [pendingTrack, setPendingTrack] = useState<SpotifyTrack | null>(null);

  const audiosRef = useRef(new Map<string, HTMLAudioElement>());
  const [playingUrl, setPlayingUrl] = useState<string | null>(null);

  const authPending = status === "loading";
  const spotifyUsable = status === "connected" && !player.notPremium;

  useEffect(() => {
    if (!open || authPending) return;
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setSearching(false);
      setSearchError(null);
      return;
    }
    setSearching(true);
    setSearchError(null);
    const ctrl = new AbortController();

    async function search(): Promise<Result[]> {
      if (spotifyUsable) {
        try {
          const tracks = await searchTracks(q, ctrl.signal);
          if (!ctrl.signal.aborted) setSpotifyFailed(false);
          return tracks.map((track) => ({ kind: "spotify", track }));
        } catch (e) {
          if (ctrl.signal.aborted) throw e;
          console.warn("Spotify search failed, using iTunes:", e);
          setSpotifyFailed(true);
        }
      }
      const songs = await searchMusic(q, ctrl.signal);
      return songs.map((song) => ({ kind: "itunes", song }));
    }

    const t = setTimeout(async () => {
      try {
        const items = await search();
        if (!ctrl.signal.aborted) setResults(items);
      } catch {
        if (ctrl.signal.aborted) return;
        setResults([]);
        setSearchError("Arama yapılamadı, tekrar dene.");
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query, open, authPending, spotifyUsable]);

  function getAudio(url: string): HTMLAudioElement {
    let audio = audiosRef.current.get(url);
    if (!audio) {
      audio = new Audio();
      audio.preload = "auto";
      audio.src = url;
      audio.onended = () => setPlayingUrl(null);
      audiosRef.current.set(url, audio);
    }
    return audio;
  }

  function stopAudio() {
    audiosRef.current.forEach((a) => a.pause());
    setPlayingUrl(null);
  }

  // Sonuçlar değişince eski sesleri bırak, yenilerin ilk birkaçını indir.
  useEffect(() => {
    const audios = audiosRef.current;
    results.slice(0, PRELOAD_COUNT).forEach((r) => {
      if (r.kind === "itunes") getAudio(r.song.previewUrl);
    });
    return () => {
      audios.forEach((a) => {
        a.onended = null;
        a.pause();
        a.removeAttribute("src");
        a.load();
      });
      audios.clear();
      setPlayingUrl(null);
    };
  }, [results]);

  function togglePreview(url: string) {
    if (playingUrl === url) {
      stopAudio();
      return;
    }
    stopAudio();
    const audio = getAudio(url);
    audio.currentTime = 0;
    setPlayingUrl(url);
    audio.play().catch((e) => {
      // Başka şarkıya geçince gelen AbortError bir hata değildir.
      if (e instanceof DOMException && e.name === "AbortError") return;
      setPlayingUrl((cur) => (cur === url ? null : cur));
      setSearchError("Önizleme çalınamadı, tekrar dokun.");
    });
  }

  function close() {
    stopAudio();
    setOpen(false);
    setQuery("");
    setResults([]);
  }

  function pickItunes(song: SongResult) {
    onChange({
      title: song.title,
      artist: song.artist,
      artworkUrl: song.artworkUrl,
      previewUrl: song.previewUrl,
    });
    close();
  }

  function pickTrackForTrim(track: SpotifyTrack) {
    // iOS sesi yalnız dokunma anında açar; trimmer açılınca şarkı hemen çalar.
    player.activateElement();
    setPendingTrack(track);
  }

  function confirmTrim(startMs: number, endMs: number) {
    if (!pendingTrack) return;
    onChange({
      title: pendingTrack.name,
      artist: pendingTrack.artists.map((a) => a.name).join(", "),
      artworkUrl: pickArtwork(pendingTrack),
      spotifyTrackUri: pendingTrack.uri,
      spotifyTrackId: pendingTrack.id,
      durationMs: pendingTrack.duration_ms,
      startMs,
      endMs,
    });
    setPendingTrack(null);
    close();
  }

  // Selected song card (collapsed view)
  if (value && !open) {
    const trimSec = value.endMs != null && value.startMs != null
      ? Math.round((value.endMs - value.startMs) / 1000)
      : null;
    return (
      <div>
        <span className="text-xs uppercase tracking-wider text-aphrodite-dark/60">
          Şarkı
        </span>
        <div className="mt-1 flex items-center gap-3 rounded-2xl bg-white/70 border border-peony-light/50 p-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={value.artworkUrl}
            alt=""
            className="h-12 w-12 rounded-lg object-cover"
          />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-aphrodite-dark truncate">
              {value.title}
            </p>
            <p className="text-xs text-aphrodite-dark/60 truncate">
              {value.artist}
              {trimSec !== null && ` · ${trimSec} sn parça`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="text-xs text-peony-default px-2 py-1"
          >
            Değiştir
          </button>
          <button
            type="button"
            onClick={() => onChange(null)}
            aria-label="Şarkıyı kaldır"
            className="h-7 w-7 grid place-items-center rounded-full bg-aphrodite-dark/10 text-aphrodite-dark/60"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
              <path
                d="M6 6l12 12M18 6L6 18"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>
    );
  }

  // "Şarkı ekle" idle button
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full flex items-center gap-2 rounded-2xl border-2 border-dashed border-peony-light/60 px-4 py-3 text-peony-default active:scale-[0.99]"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6Z" />
        </svg>
        <span className="font-medium">Şarkı ekle</span>
      </button>
    );
  }

  // Open + a track is pending trim → show the trimmer
  if (pendingTrack) {
    return (
      <SongTrimmer
        trackUri={pendingTrack.uri}
        durationMs={pendingTrack.duration_ms}
        artworkUrl={pickArtwork(pendingTrack)}
        title={pendingTrack.name}
        artist={pendingTrack.artists.map((a) => a.name).join(", ")}
        onCancel={() => setPendingTrack(null)}
        onConfirm={confirmTrim}
      />
    );
  }

  // Open: search UI
  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="text-xs uppercase tracking-wider text-aphrodite-dark/60">
          Şarkı ara
        </span>
        <button
          type="button"
          onClick={close}
          className="text-xs text-aphrodite-dark/55"
        >
          Vazgeç
        </button>
      </div>

      <input
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Şarkı veya sanatçı adı…"
        className="input-petal mt-1"
      />

      {!authPending && (!spotifyUsable || spotifyFailed) && (
        <div className="mt-2 flex items-center gap-2 text-xs text-aphrodite-dark/60">
          <p className="flex-1">
            {player.notPremium
              ? "Spotify Premium yok; 30 saniyelik hazır parçalar ekleniyor."
              : spotifyFailed && spotifyUsable
              ? "Spotify yanıt vermedi; 30 saniyelik hazır parçalar gösteriliyor."
              : `${authError ? `${authError} ` : ""}30 saniyelik parçaları hemen ekleyebilirsin. Parçayı kendin kırpmak için Spotify'a bağlan.`}
          </p>
          {!player.notPremium && (
            <button
              type="button"
              onClick={login}
              disabled={status === "connecting"}
              className="shrink-0 rounded-full border border-peony-default px-3 py-1.5 font-medium text-peony-default disabled:opacity-60"
            >
              {status === "connecting" ? "Yönlendiriliyor…" : "Bağlan"}
            </button>
          )}
        </div>
      )}

      <div className="mt-2 max-h-64 overflow-y-auto chat-scroll rounded-xl">
        {searching && results.length === 0 && (
          <div className="py-4 grid place-items-center text-peony-default">
            <PeonyIcon size={28} glow />
          </div>
        )}
        {searchError && !searching && (
          <p className="text-sm text-red-600 py-3 text-center">{searchError}</p>
        )}
        {!searching &&
          !searchError &&
          query.trim().length >= 2 &&
          results.length === 0 && (
            <p className="text-sm text-aphrodite-dark/55 py-3 text-center">
              Sonuç bulunamadı.
            </p>
          )}
        {results.map((r) =>
          r.kind === "spotify" ? (
            <ResultRow
              key={r.track.id}
              title={r.track.name}
              artist={r.track.artists.map((a) => a.name).join(", ")}
              artworkUrl={pickArtwork(r.track)}
              onPick={() => pickTrackForTrim(r.track)}
            />
          ) : (
            <ResultRow
              key={r.song.trackId}
              title={r.song.title}
              artist={r.song.artist}
              artworkUrl={r.song.artworkUrl}
              onPick={() => pickItunes(r.song)}
              onPreview={() => togglePreview(r.song.previewUrl)}
              playing={playingUrl === r.song.previewUrl}
            />
          ),
        )}
      </div>
    </div>
  );
}

function ResultRow({
  title,
  artist,
  artworkUrl,
  onPick,
  onPreview,
  playing = false,
}: {
  title: string;
  artist: string;
  artworkUrl: string;
  onPick: () => void;
  onPreview?: () => void;
  playing?: boolean;
}) {
  return (
    <div className="flex items-center gap-2 p-2 rounded-xl hover:bg-peony-light/15">
      {onPreview && (
        <button
          type="button"
          onClick={onPreview}
          aria-label={playing ? `${title} durdur` : `${title} önizle`}
          className="h-10 w-10 shrink-0 grid place-items-center rounded-full bg-aphrodite-dark/85 text-white active:scale-95"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <path d={playing ? "M7 5h4v14H7zM13 5h4v14h-4z" : "M8 5v14l11-7z"} />
          </svg>
        </button>
      )}
      <button
        type="button"
        onClick={onPick}
        className="min-w-0 flex-1 flex items-center gap-3 text-left"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={artworkUrl}
          alt=""
          className="h-12 w-12 rounded-lg object-cover shrink-0"
        />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-aphrodite-dark truncate">{title}</p>
          <p className="text-xs text-aphrodite-dark/60 truncate">{artist}</p>
        </div>
        <span className="text-xs font-medium text-white bg-peony-default rounded-full px-3 py-1.5 shrink-0">
          Seç
        </span>
      </button>
    </div>
  );
}
