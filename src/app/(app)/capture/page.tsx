"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import Image from "next/image";
import { toast } from "sonner";
import { Loader2, ShieldCheck, UploadCloud } from "lucide-react";
import { runClientOcr } from "@/lib/extraction/ocr-client";
import { preprocessImageFile } from "@/lib/extraction/preprocess";

export default function CapturePage() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [language, setLanguage] = useState("eng");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [progress, setProgress] = useState(0);

  function handleSelect(file: File | null) {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      toast.error("Please select a JPEG, PNG, or WebP image.");
      return;
    }
    setSelectedFile(file);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
  }

  async function submitCapture(skipOcr: boolean) {
    if (!selectedFile) return;
    setBusy(true);
    setProgress(5);
    abortRef.current = new AbortController();

    try {
      setStage("Optimizing image on your device…");
      const { uploadFile, ocrCanvas } = await preprocessImageFile(selectedFile);
      setProgress(20);

      let ocrText = "";
      if (!skipOcr) {
        setStage("Reading text locally (no AI API needed)…");
        try {
          const ocr = await runClientOcr(ocrCanvas, {
            languages: language,
            signal: abortRef.current.signal,
            onProgress: (p, status) => {
              setProgress(20 + Math.round(p * 0.55));
              if (status) setStage(status);
            },
          });
          ocrText = ocr.text;
        } catch {
          toast.info("Local text scan skipped — you can edit details on the next screen.");
        }
      }

      setStage("Saving securely & extracting fields…");
      setProgress(82);

      const form = new FormData();
      form.append("file", uploadFile);
      if (ocrText) form.append("ocrText", ocrText);

      const res = await fetch("/api/items/upload", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: form,
      });

      const json = (await res.json()) as { itemId?: string; error?: string };
      if (!res.ok || !json.itemId) {
        toast.error(json.error ?? "Upload failed. Please try again.");
        return;
      }

      setProgress(100);
      toast.success("Captured! Please review the extracted details.");
      router.push(`/items/${json.itemId}`);
    } catch {
      toast.error("Could not process this image.");
    } finally {
      setBusy(false);
      setStage("");
      setProgress(0);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Capture a bill or notice</h1>
        <p className="mt-1 text-sm text-[var(--muted-foreground)]">
          Niva reads your image locally in the browser first — zero external AI key required.
        </p>
      </div>

      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xs space-y-5">
        <div
          onClick={() => !busy && inputRef.current?.click()}
          className="cursor-pointer rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--background)] px-6 py-10 text-center transition hover:border-[var(--accent)]"
        >
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => handleSelect(e.target.files?.[0] ?? null)}
          />
          {previewUrl ? (
            <Image
              src={previewUrl}
              alt="Selected capture preview"
              unoptimized
              className="mx-auto max-h-72 rounded-xl object-contain shadow-xs"
            />
          ) : (
            <>
              <UploadCloud className="mx-auto h-10 w-10 text-[var(--muted-foreground)]" />
              <p className="mt-3 text-sm font-medium">Tap to upload a screenshot or photo</p>
              <p className="mt-1 text-xs text-[var(--muted-foreground)]">
                JPEG, PNG, or WebP · compressed automatically on your phone
              </p>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor="ocr-lang" className="text-xs font-medium text-[var(--muted-foreground)]">
              Document language:
            </label>
            <select
              id="ocr-lang"
              value={language}
              disabled={busy}
              onChange={(e) => setLanguage(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs outline-none"
            >
              <option value="eng">English (fastest, ~3 MB)</option>
              <option value="eng+hin">English + Hindi (beta)</option>
              <option value="eng+mar">English + Marathi (beta)</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            {selectedFile && !busy && (
              <button
                type="button"
                onClick={() => submitCapture(true)}
                className="rounded-xl border border-[var(--border)] px-3.5 py-2 text-xs font-medium text-[var(--muted-foreground)] transition hover:bg-[var(--surface-muted)]"
              >
                Skip OCR & enter manually
              </button>
            )}
            <button
              type="button"
              disabled={!selectedFile || busy}
              onClick={() => submitCapture(false)}
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-5 py-2 text-sm font-medium text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {busy ? "Processing…" : "Extract & review"}
            </button>
          </div>
        </div>

        {busy && (
          <div className="space-y-2 rounded-xl bg-[var(--surface-muted)] p-3.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium capitalize">{stage || "Working…"}</span>
              <span>{progress}%</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--border)]">
              <div
                className="h-full bg-[var(--accent)] transition-all duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        )}

        <div className="flex items-start gap-2 rounded-xl bg-[var(--accent-soft)] p-3 text-xs text-[#115e59]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            GPS &amp; camera metadata are stripped automatically on upload. Please avoid uploading
            high-sensitivity ID documents (Aadhaar/PAN/passwords) during Milestone 001 beta.
          </p>
        </div>
      </div>
    </div>
  );
}
