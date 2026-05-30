"use client";

import { useEffect, useState } from "react";
import { isSupported, getMessaging, getToken, onMessage } from "firebase/messaging";
import { doc, updateDoc } from "firebase/firestore";
import { firebaseApp, firestore } from "./firebase";

const SW_SCOPE = "/firebase-cloud-messaging-push-scope";

export type FcmStatus = "unsupported" | "default" | "granted" | "denied";

/**
 * Returns current Notification permission status, or "unsupported" if the
 * browser doesn't have Notification API or FCM (typically iOS Safari without
 * PWA install on iOS < 16.4). Hot-updates if permission changes.
 */
export function useFcmStatus(): FcmStatus {
  const [status, setStatus] = useState<FcmStatus>("default");

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("Notification" in window) || !("serviceWorker" in navigator)) {
      setStatus("unsupported");
      return;
    }
    let alive = true;
    isSupported()
      .then((ok) => {
        if (!alive) return;
        if (!ok) {
          setStatus("unsupported");
          return;
        }
        setStatus(Notification.permission as FcmStatus);
      })
      .catch(() => alive && setStatus("unsupported"));
    return () => {
      alive = false;
    };
  }, []);

  return status;
}

/**
 * Ensures the user's FCM token is registered and current. Safe to call from
 * any authenticated route — idempotent, re-runs when uid changes.
 *
 * Behavior by permission state:
 * - "granted": refresh token silently, persist to Firestore. Heals stale
 *   tokens that haven't been updated since the user last visited /chat.
 * - "default" / "denied" / "unsupported": no-op. Caller renders the
 *   NotificationBanner to prompt — permission MUST come from a user gesture
 *   (button click) on iOS PWA; setTimeout calls are silently denied.
 */
export function useEnsureFcmToken(uid: string | undefined): void {
  useEffect(() => {
    if (!uid || typeof window === "undefined") return;
    if (!("Notification" in window)) return;
    if (Notification.permission !== "granted") return;
    void persistFcmToken(uid).catch(() => {});
  }, [uid]);
}

/**
 * Request notification permission AND register token. **Must be invoked from
 * a user gesture handler** (button onClick) — iOS PWA silently denies
 * permission requests outside a gesture.
 *
 * Returns true if permission granted and token persisted successfully.
 */
export async function requestNotifications(uid: string): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (!("Notification" in window) || !("serviceWorker" in navigator)) return false;
  const supported = await isSupported().catch(() => false);
  if (!supported) return false;

  const permission = await Notification.requestPermission();
  if (permission !== "granted") return false;

  try {
    await persistFcmToken(uid);
    return true;
  } catch {
    return false;
  }
}

let foregroundHandlerInstalled = false;

async function persistFcmToken(uid: string): Promise<void> {
  const vapid = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY;
  if (!vapid) {
    console.warn("[fcm] NEXT_PUBLIC_FIREBASE_VAPID_KEY missing — skipping token registration.");
    return;
  }

  const swReg = await navigator.serviceWorker.register("/firebase-messaging-sw.js", {
    scope: SW_SCOPE,
  });

  const messaging = getMessaging(firebaseApp());

  const token = await getToken(messaging, {
    vapidKey: vapid,
    serviceWorkerRegistration: swReg,
  }).catch((e) => {
    console.warn("[fcm] getToken failed:", e);
    return null;
  });

  if (!token) return;

  try {
    await updateDoc(doc(firestore(), "users", uid), { fcmToken: token });
  } catch (e) {
    console.warn("[fcm] failed to persist token:", e);
  }

  installForegroundHandler(messaging);
}

/**
 * Foreground onMessage handler. When the tab is focused, FCM does NOT auto-
 * show notifications — the SW only fires for background pushes. We must
 * display them ourselves via the SW registration.
 *
 * Heuristic: if user is actively viewing /chat AND tab is visible, skip the
 * notification — the message will render in the list and a system alert
 * would be noise. Otherwise (on /home, /album, /plans, tab backgrounded),
 * show the notification.
 */
function installForegroundHandler(messaging: ReturnType<typeof getMessaging>): void {
  if (foregroundHandlerInstalled) return;
  foregroundHandlerInstalled = true;

  onMessage(messaging, async (payload) => {
    if (typeof document === "undefined") return;

    const onActiveChat =
      document.visibilityState === "visible" &&
      typeof location !== "undefined" &&
      location.pathname.startsWith("/chat");
    if (onActiveChat) return;

    const reg = await navigator.serviceWorker.getRegistration(SW_SCOPE);
    if (!reg) return;

    const notif = payload.notification ?? {};
    const data = (payload.data ?? {}) as Record<string, string>;
    const title = notif.title || data.title || "Paeonia";
    const tag = data.messageId || `paeonia-${Date.now()}`;

    // `renotify` Web Notifications API'da tanımlı; TS lib.dom.d.ts henüz
    // içermiyor — cast ile geçiyoruz.
    await reg.showNotification(title, {
      body: notif.body || data.body || "Bahçede yeni bir fısıltı…",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag,
      data,
      renotify: true,
    } as NotificationOptions & { renotify?: boolean });
  });
}
