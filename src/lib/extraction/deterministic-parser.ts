import {
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  PROMPT_VERSION,
  SCHEMA_VERSION,
  type ActionType,
  type ItemCategory,
  type VerificationStatus,
} from "../constants";
import {
  addDaysToIsoDate,
  getTodayIsoInTimeZone,
  isValidCalendarDate,
  localDateTimeToUtcIso,
} from "../format";

export interface FieldEvidence {
  verification_status: VerificationStatus;
  evidence: string | null;
  suspected_fabrication?: boolean;
  ambiguity_note?: string | null;
}

export interface SuggestedActionDraft {
  suggestion_key: string;
  action_type: ActionType;
  title: string;
  description: string | null;
  priority: "low" | "normal" | "high";
  due_at: string | null;
  remind_at: string | null;
}

export interface NormalizedExtraction {
  category: ItemCategory;
  title: string;
  summary: string;
  sender_or_vendor: string | null;
  reference_number: string | null;
  document_date: string | null;
  due_date: string | null;
  renewal_date: string | null;
  amount: number | null;
  currency: string;
  location: string | null;
  people: string[];
  required_documents: string[];
  important_instructions: string[];
  field_metadata: Record<string, FieldEvidence>;
  ocr_verifier_name: string;
  is_readable: boolean;
  document_detected: boolean;
  needs_clarification: boolean;
  clarification_questions: string[];
  schema_version: number;
  prompt_version: string;
  suggested_actions: SuggestedActionDraft[];
}

const KNOWN_INDIAN_PROVIDERS: ReadonlyArray<{ pattern: RegExp; name: string; defaultCategory: ItemCategory }> = [
  { pattern: /\b(bescom)\b/i, name: "BESCOM", defaultCategory: "bill" },
  { pattern: /\b(msedcl|mahavitaran)\b/i, name: "MSEDCL (Mahavitaran)", defaultCategory: "bill" },
  { pattern: /\b(tata\s*power)\b/i, name: "Tata Power", defaultCategory: "bill" },
  { pattern: /\b(adani\s*electricity)\b/i, name: "Adani Electricity", defaultCategory: "bill" },
  { pattern: /\b(bses(\s*rajdhani|\s*yamuna)?)\b/i, name: "BSES", defaultCategory: "bill" },
  { pattern: /\b(bwssb)\b/i, name: "BWSSB", defaultCategory: "bill" },
  { pattern: /\b(delhi\s*jal\s*board|djb)\b/i, name: "Delhi Jal Board", defaultCategory: "bill" },
  { pattern: /\b(jio\s*fiber|jiofiber|reliance\s*jio|\bjio\b)\b/i, name: "Jio", defaultCategory: "bill" },
  { pattern: /\b(airtel(\s*xstream|\s*black)?|bharti\s*airtel)\b/i, name: "Airtel", defaultCategory: "bill" },
  { pattern: /\b(act\s*fibernet)\b/i, name: "ACT Fibernet", defaultCategory: "bill" },
  { pattern: /\b(vodafone\s*idea|\bvi\b)\b/i, name: "Vi", defaultCategory: "bill" },
  { pattern: /\b(indane|hp\s*gas|bharat\s*gas|mgl|igl|mahanagar\s*gas)\b/i, name: "Gas Utility", defaultCategory: "bill" },
  { pattern: /\b(lic(\s*of\s*india)?)\b/i, name: "LIC of India", defaultCategory: "insurance" },
  { pattern: /\b(hdfc\s*ergo|icici\s*lombard|star\s*health|bajaj\s*allianz|niva\s*bupa)\b/i, name: "Insurance Provider", defaultCategory: "insurance" },
  { pattern: /\b(practo|apollo(\s*hospitals|\s*clinic)?|max\s*healthcare|fortis|manipal)\b/i, name: "Healthcare Clinic", defaultCategory: "appointment" },
  { pattern: /\b(irctc|indigo|air\s*india|vistara|akasa|makemytrip|goibibo)\b/i, name: "Travel Booking", defaultCategory: "travel" },
];

const CATEGORY_KEYWORDS: Record<ItemCategory, RegExp[]> = {
  bill: [
    /\b(electricity|energy\s*bill|power\s*bill|kwh|units?\s*consumed|water\s*bill|broadband|postpaid|bill\s*amount|amount\s*payable|total\s*payable|due\s*date|meter\s*no)\b/i,
  ],
  school: [
    /\b(school|student|class\s+[0-9ivx]+|grade\s+\d|ptm|parent[\s-]*teacher|tuition|term\s*fee|annual\s*day|circular|homework)\b/i,
  ],
  medical: [
    /\b(prescription|diagnosis|tablet|capsule|dosage|mg|pathology|lab\s*report|blood\s*test|rx)\b/i,
  ],
  appointment: [
    /\b(appointment|booking\s*confirmed|scheduled\s*(for|on)|consultation|dr\.?\s+[a-z]+|visit\s*date|slot|time\s*slot|check[\s-]*in)\b/i,
  ],
  travel: [
    /\b(pnr|flight|boarding|departure|arrival|airport|train|irctc|gate|seat\s*no|hotel\s*check[\s-]*in|itinerary)\b/i,
  ],
  insurance: [
    /\b(policy\s*no|policy\s*number|premium|sum\s*insured|policyholder|nominee|maturity|renewal\s*date)\b/i,
  ],
  subscription: [
    /\b(subscription|auto[\s-]*pay|autopay|recurring|next\s*billing|plan\s*renewal|membership|recharge)\b/i,
  ],
  government: [
    /\b(challan|municipal|property\s*tax|income\s*tax|gst\s*return|government\s*of|ministry|notice\s*under|rto|passport|driving\s*licen[cs]e)\b/i,
  ],
  invoice: [/\b(tax\s*invoice|gstin|subtotal|cgst|sgst|igst|invoice\s*no|hsn)\b/i],
  notice: [/\b(notice|important\s*update|reminder|attention|dear\s+(resident|member|parent|customer)|society)\b/i],
  document: [/\b(certificate|agreement|receipt|statement|summary)\b/i],
  other: [],
};

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

interface DateCandidate {
  iso: string;
  line: string;
  labelScore: number;
  kind: "due" | "issue" | "renewal" | "generic";
  ambiguous: boolean;
  ambiguityNote: string | null;
}

interface AmountCandidate {
  value: number;
  currency: string;
  line: string;
  score: number;
}

export function extractLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0);
}

function clipEvidence(line: string): string {
  return line.length > 140 ? `${line.slice(0, 137)}...` : line;
}

/**
 * Parses Indian/international currency amounts from OCR text and ranks them by
 * nearby payable-total labels while avoiding phone/meter/GSTIN lookalikes.
 */
function parseAmountCandidates(lines: string[]): AmountCandidate[] {
  const candidates: AmountCandidate[] = [];
  const amountRegex =
    /(?:₹|rs\.?|inr)\s*([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)|([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?)\s*(?:\/-|inr|rs\.?)?/gi;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prev = i > 0 ? lines[i - 1] : "";
    const ctx = `${prev} ${line}`.toLowerCase();

    // Skip lines that are clearly late-fee-only if a regular payable line exists
    const isLateFee = /\b(after\s+due\s+date|late\s+fee|penalty|surcharge)\b/i.test(line);

    let match: RegExpExecArray | null;
    amountRegex.lastIndex = 0;
    while ((match = amountRegex.exec(line)) !== null) {
      const rawNum = match[1] ?? match[2];
      if (!rawNum) continue;
      // Avoid plain integers without currency symbol unless near payable label
      const hasCurrencyToken = Boolean(match[1]) || /(?:\/-|inr|rs\.?)/i.test(match[0]);
      const normalized = rawNum.replace(/,/g, "");
      const value = Number(normalized);
      if (!Number.isFinite(value) || value <= 0 || value > 100_000_000) continue;
      // Skip 10-digit phone numbers or years
      if (!hasCurrencyToken && /^\d{4}$/.test(normalized) && value >= 1990 && value <= 2050) continue;
      if (!hasCurrencyToken && normalized.length >= 10 && !rawNum.includes(".")) continue;

      let score = hasCurrencyToken ? 2 : 0;
      if (/\b(total\s*payable|amount\s*payable|net\s*payable|amount\s*due|total\s*amount\s*due|pay\s*amount|grand\s*total|balance\s*due)\b/i.test(line)) {
        score += 6;
      } else if (/\b(total|payable|amount\s*due|bill\s*amount|fee|paid|recharge|premium)\b/i.test(line)) {
        score += 4;
      } else if (/\b(total|payable|amount\s*due|bill\s*amount|fee|paid)\b/i.test(ctx)) {
        score += 2;
      }
      if (/\b(cgst|sgst|igst|tax|discount|subsidy|rebate|tariff|rate|unit)\b/i.test(line)) {
        score -= 3;
      }
      if (isLateFee) {
        score -= 2;
      }

      if (score >= 2) {
        candidates.push({ value, currency: DEFAULT_CURRENCY, line, score });
      }
    }
  }

  return candidates.sort((a, b) => b.score - a.score || b.value - a.value);
}

/**
 * Parses numeric and named-month dates with Indian DD/MM/YYYY default and
 * explicit ambiguity detection when day <= 12 and month <= 12.
 */
function parseDateCandidates(lines: string[]): DateCandidate[] {
  const results: DateCandidate[] = [];

  const classifyLine = (line: string): { kind: DateCandidate["kind"]; labelScore: number } => {
    const lower = line.toLowerCase();
    if (/\b(due\s*date|last\s*date|pay\s*by|payable\s*by|payment\s*due|deadline|submit\s*by|valid\s*upto)\b/.test(lower)) {
      return { kind: "due", labelScore: 5 };
    }
    if (/\b(renewal\s*date|renew\s*by|expiry|expires\s*on|valid\s*till|policy\s*end)\b/.test(lower)) {
      return { kind: "renewal", labelScore: 4 };
    }
    if (/\b(bill\s*date|issue\s*date|invoice\s*date|dated|date\s*of\s*issue|transaction\s*date)\b/.test(lower)) {
      return { kind: "issue", labelScore: 3 };
    }
    if (/\b(appointment|scheduled|meeting|ptm|departure|date\s*:)\b/.test(lower)) {
      return { kind: "due", labelScore: 3 };
    }
    return { kind: "generic", labelScore: 1 };
  };

  for (const line of lines) {
    const { kind, labelScore } = classifyLine(line);

    // 1. Named month: "15 Jan 2027" / "15-January-2027"
    const namedRegex = /\b(\d{1,2})[\s\-./,]+(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)[\s\-./,]+(\d{2,4})\b/gi;
    let m: RegExpExecArray | null;
    while ((m = namedRegex.exec(line)) !== null) {
      const day = Number(m[1]);
      const month = MONTH_MAP[m[2].toLowerCase()];
      const year = normalizeYear(Number(m[3]));
      if (month && isValidCalendarDate(year, month, day)) {
        results.push({
          iso: formatIsoDate(year, month, day),
          line,
          labelScore: labelScore + 1,
          kind,
          ambiguous: false,
          ambiguityNote: null,
        });
      }
    }

    // 2. ISO date: YYYY-MM-DD
    const isoRegex = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
    while ((m = isoRegex.exec(line)) !== null) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      if (isValidCalendarDate(year, month, day)) {
        results.push({
          iso: formatIsoDate(year, month, day),
          line,
          labelScore: labelScore + 1,
          kind,
          ambiguous: false,
          ambiguityNote: null,
        });
      }
    }

    // 3. Numeric Indian DD/MM/YYYY (or DD-MM-YYYY / DD.MM.YYYY)
    const numericRegex = /\b(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})\b/g;
    while ((m = numericRegex.exec(line)) !== null) {
      const first = Number(m[1]);
      const second = Number(m[2]);
      const yearRaw = Number(m[3]);
      // Skip years like 2026 handled above
      if (m[1].length === 4) continue;
      const year = normalizeYear(yearRaw);

      if (isValidCalendarDate(year, second, first)) {
        const isAmbiguous = first <= 12 && second <= 12 && first !== second;
        results.push({
          iso: formatIsoDate(year, second, first),
          line,
          labelScore,
          kind,
          ambiguous: isAmbiguous,
          ambiguityNote: isAmbiguous
            ? `Ambiguous date "${m[0]}" — assumed DD/MM/YYYY (${formatIsoDate(year, second, first)}). Please confirm.`
            : null,
        });
      } else if (isValidCalendarDate(year, first, second)) {
        // Fallback if MM/DD/YYYY (e.g. 05/28/2026)
        results.push({
          iso: formatIsoDate(year, first, second),
          line,
          labelScore,
          kind,
          ambiguous: true,
          ambiguityNote: `Date "${m[0]}" interpreted as MM/DD/YYYY (${formatIsoDate(year, first, second)}). Please confirm.`,
        });
      }
    }
  }

  return results;
}

function normalizeYear(y: number): number {
  if (y < 100) return y >= 70 ? 1900 + y : 2000 + y;
  return y;
}

function formatIsoDate(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function parseReferenceNumber(lines: string[]): { value: string; line: string } | null {
  const refRegex =
    /\b(?:consumer|ca|account|acct|policy|invoice|bill|receipt|pnr|booking|reference|ref|order|application)\s*(?:no|number|id|#)?\s*[:.\-#]?\s*([A-Z0-9][A-Z0-9\-\/]{4,24})\b/i;
  for (const line of lines) {
    const m = refRegex.exec(line);
    if (m && m[1]) {
      const candidate = m[1].trim();
      // Reject pure alphabetic English words like "payable" or "number"
      if (/\d/.test(candidate)) {
        return { value: candidate, line };
      }
    }
  }
  return null;
}

function detectProvider(lines: string[], fullText: string): { name: string | null; line: string | null; hintCategory: ItemCategory | null } {
  for (const entry of KNOWN_INDIAN_PROVIDERS) {
    if (entry.pattern.test(fullText)) {
      const matchedLine = lines.find((l) => entry.pattern.test(l)) ?? null;
      return { name: entry.name, line: matchedLine, hintCategory: entry.defaultCategory };
    }
  }
  // Fallback: first short clean header line containing letters (not a pure date/number)
  const header = lines.find(
    (l) => l.length >= 3 && l.length <= 48 && /[a-zA-Z]{3,}/.test(l) && !/^\d/.test(l)
  );
  return { name: header ?? null, line: header ?? null, hintCategory: null };
}

function detectCategory(text: string, hintCategory: ItemCategory | null): ItemCategory {
  let best: ItemCategory = hintCategory ?? "other";
  let bestScore = hintCategory ? 1 : 0;

  for (const [cat, patterns] of Object.entries(CATEGORY_KEYWORDS) as [ItemCategory, RegExp[]][]) {
    let score = 0;
    for (const p of patterns) {
      if (p.test(text)) score += 2;
    }
    if (score > bestScore) {
      best = cat;
      bestScore = score;
    }
  }
  return best;
}

function buildReminderTimestamp(dueDateIso: string, todayIso: string, timeZone: string): string | null {
  const daysDiff =
    (Date.parse(`${dueDateIso}T12:00:00Z`) - Date.parse(`${todayIso}T12:00:00Z`)) / 86_400_000;
  const targetDate = daysDiff >= 2 ? addDaysToIsoDate(dueDateIso, -1) ?? dueDateIso : dueDateIso;
  return localDateTimeToUtcIso(targetDate, "09:00", timeZone);
}

/**
 * Pure deterministic local-first document parser (zero external AI dependency).
 * Extracts structured fields, exact OCR evidence lines, ambiguity notes, and
 * suggested reminders for representative Indian documents.
 */
export function parseDocumentDeterministically(
  ocrText: string | null | undefined,
  options: {
    timeZone?: string;
    referenceDateIso?: string;
    verifierName?: string;
  } = {}
): NormalizedExtraction {
  const timeZone = options.timeZone ?? DEFAULT_TIMEZONE;
  const todayIso = options.referenceDateIso ?? getTodayIsoInTimeZone(timeZone);
  const verifierName = options.verifierName ?? "tesseract-client";

  const trimmed = (ocrText ?? "").trim();
  const lines = extractLines(trimmed);
  const isReadable = trimmed.replace(/\s+/g, "").length >= 12;

  if (!isReadable) {
    return {
      category: "other",
      title: "Unreadable capture",
      summary: "No clear text was detected in this image. You can retake a clearer photo or add details manually.",
      sender_or_vendor: null,
      reference_number: null,
      document_date: null,
      due_date: null,
      renewal_date: null,
      amount: null,
      currency: DEFAULT_CURRENCY,
      location: null,
      people: [],
      required_documents: [],
      important_instructions: [],
      field_metadata: {},
      ocr_verifier_name: verifierName,
      is_readable: false,
      document_detected: false,
      needs_clarification: true,
      clarification_questions: [
        "Text could not be read reliably. Please enter the amount/date manually, try Enhanced AI, or upload a sharper photo.",
      ],
      schema_version: SCHEMA_VERSION,
      prompt_version: PROMPT_VERSION,
      suggested_actions: [],
    };
  }

  const provider = detectProvider(lines, trimmed);
  const category = detectCategory(trimmed, provider.hintCategory);
  const amounts = parseAmountCandidates(lines);
  const dates = parseDateCandidates(lines);
  const reference = parseReferenceNumber(lines);

  const dueCandidate =
    dates.filter((d) => d.kind === "due").sort((a, b) => b.labelScore - a.labelScore)[0] ??
    dates.filter((d) => d.kind === "generic").sort((a, b) => a.iso.localeCompare(b.iso)).pop() ??
    null;

  const issueCandidate =
    dates.filter((d) => d.kind === "issue").sort((a, b) => b.labelScore - a.labelScore)[0] ?? null;

  const renewalCandidate =
    dates.filter((d) => d.kind === "renewal").sort((a, b) => b.labelScore - a.labelScore)[0] ?? null;

  const topAmount = amounts[0] ?? null;
  const tiedAmounts =
    topAmount &&
    amounts.length > 1 &&
    amounts[1].score === topAmount.score &&
    amounts[1].value !== topAmount.value;

  const fieldMetadata: Record<string, FieldEvidence> = {};
  const clarifications: string[] = [];

  if (topAmount) {
    fieldMetadata.amount = {
      verification_status: "ocr_verified",
      evidence: clipEvidence(topAmount.line),
      ambiguity_note: tiedAmounts
        ? `Multiple possible totals found (${topAmount.value} and ${amounts[1].value}). Please confirm.`
        : null,
    };
    if (tiedAmounts) {
      clarifications.push(
        `Multiple plausible amounts found (${topAmount.currency} ${topAmount.value} and ${amounts[1].value}). Please confirm the payable total.`
      );
    }
  } else if (category === "bill" || category === "invoice") {
    clarifications.push("No payable amount was detected reliably. Please enter the amount.");
  }

  if (dueCandidate) {
    fieldMetadata.due_date = {
      verification_status: dueCandidate.ambiguous ? "unverified_model_quote" : "ocr_verified",
      evidence: clipEvidence(dueCandidate.line),
      ambiguity_note: dueCandidate.ambiguityNote,
    };
    if (dueCandidate.ambiguous && dueCandidate.ambiguityNote) {
      clarifications.push(dueCandidate.ambiguityNote);
    }
    if (dueCandidate.iso < todayIso) {
      clarifications.push(
        `The detected due date (${dueCandidate.iso}) is in the past. Please confirm if this is already paid or needs a new reminder.`
      );
    }
  } else if (category === "bill" || category === "appointment" || category === "school") {
    clarifications.push("No clear due or event date was detected. Please pick a date if you need a reminder.");
  }

  if (issueCandidate) {
    fieldMetadata.document_date = {
      verification_status: issueCandidate.ambiguous ? "unverified_model_quote" : "ocr_verified",
      evidence: clipEvidence(issueCandidate.line),
      ambiguity_note: issueCandidate.ambiguityNote,
    };
  }

  if (renewalCandidate) {
    fieldMetadata.renewal_date = {
      verification_status: renewalCandidate.ambiguous ? "unverified_model_quote" : "ocr_verified",
      evidence: clipEvidence(renewalCandidate.line),
      ambiguity_note: renewalCandidate.ambiguityNote,
    };
  }

  if (provider.name) {
    fieldMetadata.sender_or_vendor = {
      verification_status: provider.line ? "ocr_verified" : "ai_inferred",
      evidence: provider.line ? clipEvidence(provider.line) : null,
      ambiguity_note: null,
    };
  }

  if (reference) {
    fieldMetadata.reference_number = {
      verification_status: "ocr_verified",
      evidence: clipEvidence(reference.line),
      ambiguity_note: null,
    };
  }

  const label = category.charAt(0).toUpperCase() + category.slice(1);
  const title = provider.name ? `${provider.name} ${label}` : `Captured ${label}`;

  const summaryParts: string[] = [];
  if (provider.name) summaryParts.push(`From ${provider.name}.`);
  if (topAmount) summaryParts.push(`Detected amount: ${topAmount.currency} ${topAmount.value.toLocaleString("en-IN")}.`);
  if (dueCandidate) summaryParts.push(`Detected date: ${dueCandidate.iso}.`);
  if (summaryParts.length === 0) {
    summaryParts.push("Text extracted locally. Review the details below and add a reminder if needed.");
  }

  const suggestedActions: SuggestedActionDraft[] = [];
  const primaryDate = dueCandidate?.iso ?? renewalCandidate?.iso ?? null;
  if (primaryDate) {
    const remindAt = buildReminderTimestamp(primaryDate, todayIso, timeZone);
    const dueAt = localDateTimeToUtcIso(primaryDate, "18:00", timeZone);
    const actionType: ActionType =
      category === "bill" || category === "invoice" || category === "insurance"
        ? "payment"
        : category === "appointment"
          ? "event"
          : "reminder";
    suggestedActions.push({
      suggestion_key: `${actionType}:${primaryDate}:${topAmount?.value ?? "na"}`,
      action_type: actionType,
      title:
        actionType === "payment" && topAmount
          ? `Pay ${provider.name ?? label} (₹${topAmount.value.toLocaleString("en-IN")})`
          : `${provider.name ?? label} follow-up`,
      description: summaryParts.join(" "),
      priority: actionType === "payment" ? "high" : "normal",
      due_at: dueAt,
      remind_at: remindAt,
    });
  }

  const needsClarification = clarifications.length > 0;

  return {
    category,
    title: title.slice(0, 200),
    summary: summaryParts.join(" "),
    sender_or_vendor: provider.name,
    reference_number: reference?.value ?? null,
    document_date: issueCandidate?.iso ?? null,
    due_date: dueCandidate?.iso ?? null,
    renewal_date: renewalCandidate?.iso ?? null,
    amount: topAmount?.value ?? null,
    currency: topAmount?.currency ?? DEFAULT_CURRENCY,
    location: null,
    people: [],
    required_documents: [],
    important_instructions: [],
    field_metadata: fieldMetadata,
    ocr_verifier_name: verifierName,
    is_readable: true,
    document_detected: true,
    needs_clarification: needsClarification,
    clarification_questions: clarifications,
    schema_version: SCHEMA_VERSION,
    prompt_version: PROMPT_VERSION,
    suggested_actions: suggestedActions,
  };
}
