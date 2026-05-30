"use client";

import { useState } from "react";
import { useFcmStatus, requestNotifications } from "@/lib/fcm";
import { PeonyIcon } from "./PeonyIcon";

interface Props {
  uid: string;
}

/**
 * Small dismissable banner that prompts the user to grant notification
 * permission. Critical for iOS PWA — `Notification.requestPermission()`
 * MUST come from a user gesture (button onClick), so we cannot auto-prompt
 * inside a useEffect.
 *
 * Renders nothing unless:
 *   - browser supports Web Push (iOS Safari needs ≥16.4 + PWA install)
 *   - permission is currently "default" (not asked yet)
 *   - user hasn't dismissed it this session
 */
export function NotificationBanner({ uid }: Props) {
  const status = useFcmStatus();
  const [dismissed, setDismissed] = useState(false);
  const [asking, setAsking] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  if (status !== "default" || dismissed) return null;

  async function enable() {
    setAsking(true);
    setHint(null);
    try {
      const ok = await requestNotifications(uid);
      if (ok) {
        setDismissed(true);
      } else {
        setHint(
          "Bildirimler açılamadı. Uygulamayı Ana Ekrana ekli mi kontrol et.",
        );
      }
    } finally {
      setAsking(false);
    }
  }

  return (
    <div className="relative mx-1 my-2 rounded-2xl border border-peony-light/50 bg-white/85 backdrop-blur-sm shadow-petal px-4 py-3 flex items-center gap-3">
      <span className="shrink-0 h-9 w-9 grid place-items-center rounded-full bg-peony-light/30 text-peony-default">
        <PeonyIcon size={20} glow />
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm text-aphrodite-dark leading-tight">
          Bahçeye yeni bir fısıltı düştüğünde haberin olsun.
        </p>
        {hint && (
          <p className="text-[11px] text-aphrodite-dark/55 mt-0.5">{hint}</p>
        )}
      </div>
      <button
        type="button"
        onClick={enable}
        disabled={asking}
        className="shrink-0 px-3 py-1.5 rounded-full bg-peony-default text-white text-xs font-medium shadow-blush-soft active:scale-95 disabled:opacity-50"
      >
        {asking ? "…" : "Aç"}
      </button>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="Kapat"
        className="shrink-0 h-7 w-7 grid place-items-center rounded-full text-aphrodite-dark/45 hover:text-aphrodite-dark active:scale-90"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
          <path
            d="M6 6l12 12M18 6L6 18"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  );
}
