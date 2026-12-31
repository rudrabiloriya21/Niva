"use client";

import Link from "next/link";
import Image from "next/image";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Loader2,
  Sparkles,
  Trash2,
} from "lucide-react";
import { EvidenceBadge } from "@/components/items/evidence-badge";
import { CATEGORY_LABELS, ITEM_CATEGORIES, type ItemCategory } from "@/lib/constants";
import { toDatetimeLocalValue } from "@/lib/format";

interface FieldMeta {
  verification_status: string;
  evidence: string | null;
  suspected_fabrication?: boolean;
  ambiguity_note?: string | null;
}

interface ExtractedData {
  category: ItemCategory;
  summary: string;
  sender_or_vendor: string | null;
  reference_number: string | null;
  document_date: string | null;
  due_date: string | null;
  renewal_date: string | null;
  amount: number | string | null;
  currency: string;
  extraction_engine: string;
  model_used: string | null;
  needs_clarification: boolean;
  clarification_questions: string[];
  field_metadata: Record<string, FieldMeta>;
}

interface ActionRow {
  id: string;
  title: string;
  description: string | null;
  status: string;
  remind_at: string | null;
  due_at: string | null;
}

interface ItemDetail {
  id: string;
  title: string | null;
  status: string;
  raw_text: string | null;
}

export default function ItemDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [item, setItem] = useState<ItemDetail | null>(null);
  const [extracted, setExtracted] = useState<ExtractedData | null>(null);
  const [actions, setActions] = useState<ActionRow[]>([]);
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [enhancing, setEnhancing] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [reminderEdits, setReminderEdits] = useState<Record<string, string>>({});

  // Editable form state
  const [category, setCategory] = useState<ItemCategory>("other");
  const [summary, setSummary] = useState("");
  const [vendor, setVendor] = useState("");
  const [refNo, setRefNo] = useState("");
  const [amount, setAmount] = useState("");
  const [dueDate, setDueDate] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/items/${id}`);
      if (!res.ok) {
        toast.error("Could not load this document.");
        router.replace("/inbox");
        return;
      }
      const data = (await res.json()) as {
        item: ItemDetail;
        extracted: ExtractedData | null;
        actions: ActionRow[];
        signedUrl: string | null;
      };
      setItem(data.item);
      setExtracted(data.extracted);
      setActions(data.actions);
      setSignedUrl(data.signedUrl);
      if (data.extracted) {
        setCategory(data.extracted.category);
        setSummary(data.extracted.summary);
        setVendor(data.extracted.sender_or_vendor ?? "");
        setRefNo(data.extracted.reference_number ?? "");
        setAmount(data.extracted.amount !== null ? String(data.extracted.amount) : "");
        setDueDate(data.extracted.due_date ?? "");
      }
      const edits: Record<string, string> = {};
      for (const a of data.actions) {
        edits[a.id] = toDatetimeLocalValue(a.remind_at);
      }
      setReminderEdits(edits);
    } finally {
      setLoading(false);
    }
  }, [id, router]);

  // Defer data load to avoid synchronous setState during render (cascading renders)
  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function saveChanges() {
    setSaving(true);
    try {
      const res = await fetch(`/api/items/${id}/extraction`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category,
          summary: summary.trim() || "Captured document",
          sender_or_vendor: vendor.trim() || null,
          reference_number: refNo.trim() || null,
          amount: amount.trim() === "" ? null : Number(amount),
          due_date: dueDate.trim() || null,
          confirmAll: true,
        }),
      });
      if (!res.ok) {
        const err = (await res.json()) as { error?: string };
        toast.error(err.error ?? "Could not save edits.");
        return;
      }
      toast.success("Details saved and marked confirmed.");
      await load();
    } finally {
      setSaving(false);
    }
  }

  async function enhanceWithAi() {
    setEnhancing(true);
    try {
      const res = await fetch(`/api/items/${id}/extract`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({ mode: "ai" }),
      });
      const json = (await res.json()) as { error?: string; code?: string; isFallback?: boolean };
      if (!res.ok) {
        toast.error(json.error ?? "Could not enhance with AI.");
        return;
      }
      toast.success(
        json.isFallback
          ? "External AI unavailable — kept your local OCR extraction."
          : "AI enhancement complete. Please verify highlighted quotes."
      );
      await load();
    } finally {
      setEnhancing(false);
    }
  }

  async function approveAction(action: ActionRow) {
    setApprovingId(action.id);
    try {
      const localVal = reminderEdits[action.id];
      const remindIso = localVal ? new Date(localVal).toISOString() : action.remind_at;
      const res = await fetch(`/api/actions/${action.id}/approve`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          title: action.title,
          description: action.description,
          remind_at: remindIso,
          due_at: action.due_at,
        }),
      });
      if (!res.ok) {
        toast.error("Could not approve reminder.");
        return;
      }
      toast.success("Reminder approved and added to Home!");
      await load();
    } finally {
      setApprovingId(null);
    }
  }

  async function createManualReminder() {
    const title = vendor ? `Follow up: ${vendor}` : item?.title ?? "Follow up";
    const remindIso = dueDate ? new Date(`${dueDate}T09:00:00`).toISOString() : null;
    const res = await fetch("/api/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        action_type: category === "bill" ? "payment" : "reminder",
        remind_at: remindIso,
        due_at: remindIso,
        source_item_id: id,
      }),
    });
    if (!res.ok) {
      toast.error("Could not create reminder.");
      return;
    }
    toast.success("Reminder created on your Home dashboard.");
    await load();
  }

  async function deleteItem() {
    if (!confirm("Delete this document and its stored image permanently?")) return;
    const res = await fetch(`/api/items/${id}`, { method: "DELETE" });
    if (!res.ok) {
      toast.error("Could not delete item.");
      return;
    }
    toast.success("Document deleted.");
    router.replace("/inbox");
  }

  if (loading || !item) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-[var(--muted-foreground)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading document…
      </div>
    );
  }

  const meta = extracted?.field_metadata ?? {};

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/inbox"
            className="rounded-lg p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--surface-muted)]"
          >
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              {item.title || "Review document"}
            </h1>
            <p className="text-xs text-[var(--muted-foreground)]">
              Engine: {extracted?.extraction_engine.replace(/_/g, " ") ?? "none"}
              {extracted?.model_used ? ` · ${extracted.model_used}` : ""}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={enhancing}
            onClick={enhanceWithAi}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium transition hover:bg-[var(--surface-muted)] disabled:opacity-60"
          >
            {enhancing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />}
            Enhance with AI
          </button>
          <button
            type="button"
            onClick={deleteItem}
            className="rounded-xl border border-[var(--border)] p-2 text-[var(--muted-foreground)] transition hover:bg-[var(--danger-soft)] hover:text-[#b91c1c]"
            aria-label="Delete document"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {extracted?.needs_clarification && extracted.clarification_questions?.length > 0 && (
        <div className="rounded-2xl border border-[#fde68a] bg-[#fffbeb] p-4 text-sm text-[#92400e]">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4" /> Please verify a few details
          </div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
            {extracted.clarification_questions.map((q, idx) => (
              <li key={idx}>{q}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Image Preview */}
        <div className="space-y-4">
          <div className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            {signedUrl ? (
              <Image
                src={signedUrl}
                alt="Uploaded document"
                unoptimized
                className="mx-auto max-h-96 rounded-xl object-contain"
              />
            ) : (
              <p className="py-12 text-center text-xs text-[var(--muted-foreground)]">
                No image preview available.
              </p>
            )}
          </div>

          {item.raw_text && (
            <details className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <summary className="cursor-pointer text-xs font-medium text-[var(--muted-foreground)]">
                View raw local OCR text
              </summary>
              <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap rounded-xl bg-[var(--background)] p-3 font-mono text-[11px] leading-relaxed">
                {item.raw_text}
              </pre>
            </details>
          )}
        </div>

        {/* Editable Extraction + Reminders */}
        <div className="space-y-5">
          <div className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xs">
            <h2 className="text-sm font-semibold">Extracted details</h2>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium">
                Category
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ItemCategory)}
                  className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm"
                >
                  {ITEM_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-xs font-medium">
                <span className="flex items-center justify-between gap-2">
                  Provider / Sender
                  {meta.sender_or_vendor && (
                    <EvidenceBadge status={meta.sender_or_vendor.verification_status} />
                  )}
                </span>
                <input
                  value={vendor}
                  onChange={(e) => setVendor(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm"
                />
              </label>

              <label className="block text-xs font-medium">
                <span className="flex items-center justify-between gap-2">
                  Amount ({extracted?.currency ?? "INR"})
                  {meta.amount && <EvidenceBadge status={meta.amount.verification_status} />}
                </span>
                <input
                  type="number"
                  step="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm"
                />
                {meta.amount?.evidence && (
                  <span className="mt-1 block truncate text-[11px] text-[var(--muted-foreground)]">
                    Evidence: &ldquo;{meta.amount.evidence}&rdquo;
                  </span>
                )}
              </label>

              <label className="block text-xs font-medium">
                <span className="flex items-center justify-between gap-2">
                  Due / Event Date
                  {meta.due_date && <EvidenceBadge status={meta.due_date.verification_status} />}
                </span>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm"
                />
                {meta.due_date?.evidence && (
                  <span className="mt-1 block truncate text-[11px] text-[var(--muted-foreground)]">
                    Evidence: &ldquo;{meta.due_date.evidence}&rdquo;
                  </span>
                )}
              </label>
            </div>

            <label className="block text-xs font-medium">
              <span className="flex items-center justify-between gap-2">
                Reference / Consumer No.
                {meta.reference_number && (
                  <EvidenceBadge status={meta.reference_number.verification_status} />
                )}
              </span>
              <input
                value={refNo}
                onChange={(e) => setRefNo(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm"
              />
            </label>

            <label className="block text-xs font-medium">
              Summary
              <textarea
                rows={2}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm"
              />
            </label>

            <button
              type="button"
              disabled={saving}
              onClick={saveChanges}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--foreground)] px-4 py-2.5 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-60"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Save &amp; confirm details
            </button>
          </div>

          {/* Suggested / Approved Actions */}
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Reminders</h2>
              <button
                type="button"
                onClick={createManualReminder}
                className="text-xs font-medium text-[var(--accent)] hover:underline"
              >
                + Add reminder
              </button>
            </div>

            {actions.length === 0 ? (
              <p className="text-xs text-[var(--muted-foreground)]">
                No suggested reminder yet. Tap &ldquo;+ Add reminder&rdquo; to schedule one manually.
              </p>
            ) : (
              actions.map((action) => (
                <div
                  key={action.id}
                  className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium">{action.title}</p>
                    <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-medium capitalize text-[var(--muted-foreground)]">
                      {action.status}
                    </span>
                  </div>
                  <input
                    type="datetime-local"
                    value={reminderEdits[action.id] ?? ""}
                    onChange={(e) =>
                      setReminderEdits((prev) => ({ ...prev, [action.id]: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                  />
                  {action.status === "suggested" && (
                    <button
                      type="button"
                      disabled={approvingId === action.id}
                      onClick={() => approveAction(action)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-medium text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-60"
                    >
                      {approvingId === action.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      Approve reminder
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
