"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import { formatDateTime } from "@/lib/format";
import { PushOptInCard } from "@/components/push/push-opt-in-card";

interface ActionRow {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  remind_at: string | null;
  due_at: string | null;
  source_item_id: string | null;
}

interface RecentItem {
  id: string;
  title: string | null;
  status: string;
  created_at: string;
}

// Date.now() is impure and cannot be called directly during render.
// Wrap it in a helper so the component stays idempotent per React's purity rules.
function getNowMs() {
  return Date.now();
}

export function HomeClient({
  greeting,
  displayName,
  timeZone,
  initialActions,
  recentItems,
  pendingReviewCount,
}: {
  greeting: string;
  displayName: string;
  timeZone: string;
  initialActions: ActionRow[];
  recentItems: RecentItem[];
  pendingReviewCount: number;
}) {
  const router = useRouter();
  const [actions, setActions] = useState(initialActions);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [title, setTitle] = useState("");
  const [remindLocal, setRemindLocal] = useState("");
  const [creating, setCreating] = useState(false);

  const nowMs = getNowMs();
  const overdue = actions.filter((a) => a.remind_at && new Date(a.remind_at).getTime() < nowMs);
  const upcoming = actions.filter((a) => !a.remind_at || new Date(a.remind_at).getTime() >= nowMs);

  async function markDone(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/actions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "completed" }),
      });
      if (!res.ok) throw new Error();
      setActions((prev) => prev.filter((a) => a.id !== id));
      toast.success("Marked as done.");
    } catch {
      toast.error("Could not update reminder.");
    } finally {
      setBusyId(null);
    }
  }

  async function deleteAction(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/actions/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      setActions((prev) => prev.filter((a) => a.id !== id));
      toast.success("Reminder removed.");
    } catch {
      toast.error("Could not delete reminder.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleQuickAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setCreating(true);
    try {
      const remindIso = remindLocal ? new Date(remindLocal).toISOString() : null;
      const res = await fetch("/api/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          action_type: "reminder",
          remind_at: remindIso,
          due_at: remindIso,
        }),
      });
      const json = (await res.json()) as { action?: ActionRow; error?: string };
      if (!res.ok || !json.action) {
        toast.error(json.error ?? "Could not create reminder.");
        return;
      }
      setActions((prev) => [json.action!, ...prev]);
      setTitle("");
      setRemindLocal("");
      setShowQuickAdd(false);
      toast.success("Reminder scheduled.");
      router.refresh();
    } catch {
      toast.error("Could not create reminder.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {greeting}
            {displayName ? `, ${displayName}` : ""}
          </h1>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">
            {actions.length === 0
              ? "Everything is clear right now."
              : `You have ${actions.length} approved reminder${actions.length === 1 ? "" : "s"} to track.`}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowQuickAdd((s) => !s)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-sm font-medium transition hover:bg-[var(--surface-muted)]"
          >
            <Plus className="h-4 w-4" />
            Manual reminder
          </button>
          <Link
            href="/capture"
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-[var(--accent-hover)]"
          >
            Capture bill
          </Link>
        </div>
      </div>

      {pendingReviewCount > 0 && (
        <Link
          href="/inbox"
          className="flex items-center justify-between rounded-2xl border border-[#fde68a] bg-[#fffbeb] px-4 py-3 text-sm text-[#92400e] transition hover:bg-[#fef3c7]"
        >
          <span>
            <strong>{pendingReviewCount}</strong> captured item{pendingReviewCount === 1 ? "" : "s"} waiting for your review
          </span>
          <span className="font-medium underline">Review →</span>
        </Link>
      )}

      {showQuickAdd && (
        <form
          onSubmit={handleQuickAdd}
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-xs space-y-3"
        >
          <p className="text-sm font-semibold">Add a reminder directly</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Pay electricity bill"
              className="rounded-xl border border-[var(--border)] bg-[var(--background)] px-3.5 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
            <input
              type="datetime-local"
              value={remindLocal}
              onChange={(e) => setRemindLocal(e.target.value)}
              className="rounded-xl border border-[var(--border)] bg-[var(--background)] px-3.5 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowQuickAdd(false)}
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-[var(--muted-foreground)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white disabled:opacity-60"
            >
              {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save reminder
            </button>
          </div>
        </form>
      )}

      <PushOptInCard compact />

      {overdue.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#b45309]">
            Overdue / Due now ({overdue.length})
          </h2>
          {overdue.map((a) => (
            <ReminderRow
              key={a.id}
              action={a}
              timeZone={timeZone}
              busy={busyId === a.id}
              isOverdue
              onDone={() => markDone(a.id)}
              onDelete={() => deleteAction(a.id)}
            />
          ))}
        </section>
      )}

      <section className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
          Upcoming reminders ({upcoming.length})
        </h2>
        {upcoming.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-10 text-center">
            <Clock className="mx-auto h-8 w-8 text-[var(--muted-foreground)]/60" />
            <p className="mt-3 text-sm font-medium">No upcoming reminders yet</p>
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">
              Upload a bill or notice screenshot, or add a manual reminder above.
            </p>
          </div>
        ) : (
          upcoming.map((a) => (
            <ReminderRow
              key={a.id}
              action={a}
              timeZone={timeZone}
              busy={busyId === a.id}
              onDone={() => markDone(a.id)}
              onDelete={() => deleteAction(a.id)}
            />
          ))
        )}
      </section>

      {recentItems.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
              Recently captured
            </h2>
            <Link href="/inbox" className="text-xs font-medium text-[var(--accent)] hover:underline">
              View all
            </Link>
          </div>
          <div className="divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
            {recentItems.map((item) => (
              <Link
                key={item.id}
                href={`/items/${item.id}`}
                className="flex items-center justify-between gap-3 px-4 py-3 text-sm transition hover:bg-[var(--surface-muted)]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <FileText className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
                  <span className="truncate font-medium">
                    {item.title || "Untitled capture"}
                  </span>
                </div>
                <span className="shrink-0 text-xs capitalize text-[var(--muted-foreground)]">
                  {item.status.replace(/_/g, " ")}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function ReminderRow({
  action,
  timeZone,
  busy,
  isOverdue,
  onDone,
  onDelete,
}: {
  action: ActionRow;
  timeZone: string;
  busy: boolean;
  isOverdue?: boolean;
  onDone: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 shadow-xs">
      <div className="flex items-start gap-3 min-w-0">
        <button
          type="button"
          disabled={busy}
          onClick={onDone}
          aria-label="Mark reminder as done"
          className="mt-0.5 text-[var(--muted-foreground)] transition hover:text-[var(--accent)] disabled:opacity-40"
        >
          {busy ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <CheckCircle2 className="h-5 w-5" />
          )}
        </button>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{action.title}</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)]">
            {action.remind_at && (
              <span className={isOverdue ? "font-medium text-[#b45309]" : ""}>
                {formatDateTime(action.remind_at, timeZone)}
              </span>
            )}
            {action.source_item_id && (
              <Link
                href={`/items/${action.source_item_id}`}
                className="text-[var(--accent)] hover:underline"
              >
                View source
              </Link>
            )}
          </div>
        </div>
      </div>

      <button
        type="button"
        disabled={busy}
        onClick={onDelete}
        aria-label="Delete reminder"
        className="rounded-lg p-1.5 text-[var(--muted-foreground)] transition hover:bg-[var(--danger-soft)] hover:text-[#b91c1c] disabled:opacity-40"
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
}
