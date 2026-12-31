import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertCircle, CheckCircle2, Clock, FileText } from "lucide-react";
import { DEFAULT_TIMEZONE } from "@/lib/constants";
import { getAdminDb } from "@/lib/firebase/admin";
import { ensureUserProfile, getServerUser } from "@/lib/firebase/server-auth";
import { formatDateTime } from "@/lib/format";

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  uploaded: { label: "Uploaded", cls: "bg-[#f5f5f4] text-[#52525b]" },
  processing: { label: "Processing", cls: "bg-[#eff6ff] text-[#1d4ed8]" },
  extracted: { label: "Ready to review", cls: "bg-[#f0fdfa] text-[#0f766e]" },
  needs_clarification: { label: "Needs confirmation", cls: "bg-[#fffbeb] text-[#b45309]" },
  reviewed: { label: "Reviewed", cls: "bg-[#ecfdf5] text-[#047857]" },
  failed: { label: "Failed", cls: "bg-[#fef2f2] text-[#b91c1c]" },
  retention_expired: { label: "Image expired", cls: "bg-[#f5f5f4] text-[#71717a]" },
};

export default async function InboxPage() {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const db = getAdminDb();
  const [profile, itemsSnap] = await Promise.all([
    ensureUserProfile(user),
    db.collection("items").where("user_id", "==", user.uid).limit(50).get(),
  ]);

  const timeZone = String(profile.timezone ?? DEFAULT_TIMEZONE);
  const items = itemsSnap.docs
    .map((d) => d.data() as { id: string; title: string | null; status: string; created_at: string })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Inbox</h1>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">
            Every bill, notice, and screenshot you&apos;ve shared with Niva.
          </p>
        </div>
        <Link
          href="/capture"
          className="rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white transition hover:bg-[var(--accent-hover)]"
        >
          + Capture
        </Link>
      </div>

      {items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <FileText className="mx-auto h-9 w-9 text-[var(--muted-foreground)]/60" />
          <p className="mt-3 text-sm font-medium">Your inbox is empty</p>
          <p className="mt-1 text-xs text-[var(--muted-foreground)]">
            Upload a bill or screenshot to get started.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-xs">
          {items.map((item) => {
            const badge = STATUS_BADGE[item.status] ?? STATUS_BADGE.uploaded;
            const Icon =
              item.status === "needs_clarification"
                ? AlertCircle
                : item.status === "reviewed"
                  ? CheckCircle2
                  : Clock;
            return (
              <Link
                key={item.id}
                href={`/items/${item.id}`}
                className="flex items-center justify-between gap-4 px-4 py-3.5 transition hover:bg-[var(--surface-muted)]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Icon className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {item.title || "Untitled capture"}
                    </p>
                    <p className="text-xs text-[var(--muted-foreground)]">
                      {formatDateTime(item.created_at, timeZone)}
                    </p>
                  </div>
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.cls}`}>
                  {badge.label}
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
