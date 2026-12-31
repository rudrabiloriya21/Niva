"use client";

import { AlertTriangle, CheckCircle2, HelpCircle, UserCheck } from "lucide-react";
import type { VerificationStatus } from "@/lib/constants";

const STYLES: Record<
  VerificationStatus,
  { label: string; className: string; icon: typeof CheckCircle2 }
> = {
  ocr_verified: {
    label: "OCR matched",
    className: "bg-[#f0fdfa] text-[#0f766e] border-[#ccfbf1]",
    icon: CheckCircle2,
  },
  unverified_model_quote: {
    label: "Unverified — confirm",
    className: "bg-[#fffbeb] text-[#b45309] border-[#fde68a]",
    icon: AlertTriangle,
  },
  ai_inferred: {
    label: "AI guess — verify",
    className: "bg-[#fffbeb] text-[#b45309] border-[#fde68a]",
    icon: HelpCircle,
  },
  user_confirmed: {
    label: "Confirmed by you",
    className: "bg-[#f5f5f4] text-[#52525b] border-[#e7e5e4]",
    icon: UserCheck,
  },
};

export function EvidenceBadge({ status }: { status?: string }) {
  const key = (status && status in STYLES ? status : "unverified_model_quote") as VerificationStatus;
  const cfg = STYLES[key];
  const Icon = cfg.icon;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${cfg.className}`}
    >
      <Icon className="h-3 w-3" />
      {cfg.label}
    </span>
  );
}
