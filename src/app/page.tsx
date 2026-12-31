import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, BellRing, CheckCircle2, ShieldCheck, Sparkles } from "lucide-react";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export default async function LandingPage() {
  try {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user) redirect("/home");
  } catch {
    // Env may not be configured yet during initial local preview
  }

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)]">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)] text-white font-semibold shadow-sm">
            N
          </div>
          <div>
            <span className="text-lg font-semibold tracking-tight">Niva</span>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/login"
            className="rounded-lg px-4 py-2 text-sm font-medium text-[var(--muted-foreground)] transition hover:text-[var(--foreground)]"
          >
            Log in
          </Link>
          <Link
            href="/signup"
            className="rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-[var(--accent-hover)]"
          >
            Get started
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 pb-20 pt-14 md:pt-24">
        <div className="max-w-2xl">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-xs font-medium text-[var(--accent)]">
            <Sparkles className="h-3.5 w-3.5" />
            Life, handled.
          </span>
          <h1 className="mt-5 text-4xl font-semibold leading-tight tracking-tight md:text-5xl">
            Stop losing bills, notices, and due dates across apps.
          </h1>
          <p className="mt-5 text-lg leading-relaxed text-[var(--muted-foreground)]">
            Share any screenshot or bill with Niva. It reads the important details right on your
            device, shows exact evidence for every number and date, lets you approve reminders,
            and follows up on time.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link
              href="/signup"
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-6 py-3 text-sm font-medium text-white shadow-sm transition hover:bg-[var(--accent-hover)]"
            >
              Start free
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/login"
              className="inline-flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-3 text-sm font-medium text-[var(--foreground)] transition hover:bg-[var(--surface-muted)]"
            >
              Sign in to workspace
            </Link>
          </div>
        </div>

        <div className="mt-16 grid gap-4 md:grid-cols-3">
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-base font-semibold">Private, local-first OCR</h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--muted-foreground)]">
              Bills are read directly in your browser first, GPS metadata is stripped on upload,
              and optional AI is only used with your explicit consent.
            </p>
          </div>

          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-base font-semibold">Evidence before action</h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--muted-foreground)]">
              Every amount and due date shows the line it came from. Ambiguous dates ask for
              confirmation—Niva never invents details or acts without approval.
            </p>
          </div>

          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <BellRing className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-base font-semibold">Built for India</h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--muted-foreground)]">
              Understands ₹ / INR formatting, DD/MM/YYYY dates, IST reminders, and Indian
              utilities, school notices, and appointments.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
