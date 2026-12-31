"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff, Loader2 } from "lucide-react";
import { toast } from "sonner";

function urlBase64ToUint8Array(base64String: string): ArrayBuffer {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray.buffer;
}

export function PushOptInCard({ compact = false }: { compact?: boolean }) {
  const [supported, setSupported] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [loading, setLoading] = useState(false);
  const vapidKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

  useEffect(() => {
    const ok =
      typeof window !== "undefined" &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window;
    // Defer state update to avoid synchronous setState during render (cascading renders)
    setTimeout(() => setSupported(ok), 0);
    if (!ok) return;

    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => setSubscribed(Boolean(sub)))
      .catch(() => {});
  }, []);

  async function enablePush() {
    if (!vapidKey) {
      toast.info("Push keys are not configured yet on this environment.");
      return;
    }
    setLoading(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        toast.error("Notification permission was denied.");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidKey),
      });
      const json = sub.toJSON();
      const res = await fetch("/api/push/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: json.keys,
        }),
      });
      if (!res.ok) {
        const err = (await res.json()) as { error?: string };
        toast.error(err.error ?? "Could not save notification subscription.");
        return;
      }
      setSubscribed(true);
      toast.success("Notifications enabled on this device.");
    } catch {
      toast.error("Could not enable notifications.");
    } finally {
      setLoading(false);
    }
  }

  async function disablePush() {
    setLoading(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/subscriptions", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setSubscribed(false);
      toast.success("Notifications turned off for this device.");
    } catch {
      toast.error("Could not disable notifications.");
    } finally {
      setLoading(false);
    }
  }

  if (!supported) {
    return compact ? null : (
      <p className="text-xs text-[var(--muted-foreground)]">
        Web Push is not supported in this browser. On iOS Safari (16.4+), tap Share → Add to Home
        Screen first.
      </p>
    );
  }

  if (compact && subscribed) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
          {subscribed ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
        </div>
        <div>
          <p className="text-sm font-medium">
            {subscribed ? "Notifications active on this device" : "Get reminded on time"}
          </p>
          <p className="text-xs text-[var(--muted-foreground)]">
            {subscribed
              ? "Niva sends minimal reminder alerts even when tabs are closed."
              : "Enable Web Push so approved reminders reach your phone even when closed."}
          </p>
        </div>
      </div>

      <button
        type="button"
        disabled={loading}
        onClick={subscribed ? disablePush : enablePush}
        className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium transition disabled:opacity-60 ${
          subscribed
            ? "border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-muted)]"
            : "bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)]"
        }`}
      >
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {subscribed ? "Turn off" : "Enable notifications"}
      </button>
    </div>
  );
}
