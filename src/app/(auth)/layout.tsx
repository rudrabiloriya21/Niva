import Link from "next/link";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--background)] px-4 py-12">
      <Link href="/" className="mb-8 flex items-center gap-2.5">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)] text-white font-semibold shadow-sm">
          N
        </div>
        <span className="text-xl font-semibold tracking-tight">Niva</span>
      </Link>
      <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-xs sm:p-8">
        {children}
      </div>
      <p className="mt-6 text-xs text-[var(--muted-foreground)]">
        Life, handled. Private by design.
      </p>
    </div>
  );
}
