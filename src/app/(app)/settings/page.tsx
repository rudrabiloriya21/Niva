"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { toast } from "sonner";
import { Download, Loader2, Shield, Trash2 } from "lucide-react";
import { PushOptInCard } from "@/components/push/push-opt-in-card";
import { getFirebaseAuth, getFirebaseDb } from "@/lib/firebase/client";

export default function SettingsPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [aiConsented, setAiConsented] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [deleteText, setDeleteText] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(getFirebaseAuth(), (fbUser) => {
      if (!fbUser) {
        setLoading(false);
        return;
      }
      getDoc(doc(getFirebaseDb(), "profiles", fbUser.uid))
        .then((snap) => {
          if (!snap.exists()) return;
          const p = snap.data();
          const active = Boolean(
            p.ai_consent_at &&
              (!p.ai_consent_withdrawn_at ||
                new Date(p.ai_consent_at).getTime() >
                  new Date(p.ai_consent_withdrawn_at).getTime())
          );
          setAiConsented(active);
        })
        .catch(() => {})
        .finally(() => setLoading(false));
    });
    return () => unsubscribe();
  }, []);

  async function toggleConsent() {
    setConsentBusy(true);
    try {
      const res = await fetch("/api/consent/ai", {
        method: aiConsented ? "DELETE" : "POST",
      });
      if (!res.ok) throw new Error();
      setAiConsented(!aiConsented);
      toast.success(
        aiConsented
          ? "External AI consent withdrawn. Local OCR continues working."
          : "External AI consent recorded."
      );
    } catch {
      toast.error("Could not update consent.");
    } finally {
      setConsentBusy(false);
    }
  }

  async function handleDeleteAccount() {
    if (deleteText !== "DELETE MY ACCOUNT") {
      toast.error('Please type "DELETE MY ACCOUNT" to confirm.');
      return;
    }
    setDeleting(true);
    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: deleteText }),
      });
      const json = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        toast.error(json.error ?? "Account deletion failed.");
        return;
      }
      toast.success(json.message ?? "Your account has been deleted.");
      await signOut(getFirebaseAuth()).catch(() => {});
      router.replace("/");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-[var(--muted-foreground)]">
          Manage notifications, privacy consent, data export, and account deletion.
        </p>
      </div>

      <section className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
          Notifications
        </h2>
        <PushOptInCard />
      </section>

      <section className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xs">
        <div className="flex items-start gap-3">
          <Shield className="mt-0.5 h-5 w-5 text-[var(--accent)]" />
          <div>
            <h2 className="text-sm font-semibold">Optional External AI Processing</h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--muted-foreground)]">
              Local browser OCR works with zero external AI. Granting consent allows you to tap
              &ldquo;Enhance with AI&rdquo; on complex documents using configured providers (such
              as Cloudflare Workers AI or Groq). You can withdraw consent anytime.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={loading || consentBusy}
          onClick={toggleConsent}
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--border)] px-4 py-2 text-xs font-medium transition hover:bg-[var(--surface-muted)] disabled:opacity-60"
        >
          {consentBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {aiConsented ? "Withdraw external AI consent" : "Grant external AI consent"}
        </button>
      </section>

      <section className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xs">
        <h2 className="text-sm font-semibold">Export your data</h2>
        <p className="text-xs text-[var(--muted-foreground)]">
          Download a JSON archive of your profile, extracted details, correction history, actions,
          relationships, and short-lived download links for stored images.
        </p>
        <a
          href="/api/account/export"
          className="inline-flex items-center gap-2 rounded-xl border border-[var(--border)] px-4 py-2 text-xs font-medium transition hover:bg-[var(--surface-muted)]"
        >
          <Download className="h-4 w-4" />
          Download JSON export
        </a>
      </section>

      <section className="space-y-3 rounded-2xl border border-[#fecaca] bg-[#fef2f2] p-5">
        <h2 className="text-sm font-semibold text-[#991b1b]">Delete account</h2>
        <p className="text-xs text-[#7f1d1d]">
          This permanently locks your account, purges your stored images, and deletes all saved
          records. Type <strong>DELETE MY ACCOUNT</strong> to confirm.
        </p>
        <input
          value={deleteText}
          onChange={(e) => setDeleteText(e.target.value)}
          placeholder="DELETE MY ACCOUNT"
          className="w-full rounded-xl border border-[#fca5a5] bg-white px-3 py-2 text-sm outline-none"
        />
        <button
          type="button"
          disabled={deleting || deleteText !== "DELETE MY ACCOUNT"}
          onClick={handleDeleteAccount}
          className="inline-flex items-center gap-2 rounded-xl bg-[#b91c1c] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#991b1b] disabled:opacity-50"
        >
          {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
          Permanently delete account
        </button>
      </section>
    </div>
  );
}
