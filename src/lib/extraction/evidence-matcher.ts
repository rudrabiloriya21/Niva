import type { FieldEvidence } from "./deterministic-parser";

function normalizeForMatch(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[₹]/g, " inr ")
    .replace(/\brs\.?\s*/g, " inr ")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeDigits(input: string): string {
  return input.replace(/[, ]+/g, "").replace(/\.00\b/g, "");
}

/**
 * Independently checks whether an AI-claimed evidence quote actually exists
 * inside the OCR text. NEVER marks an AI field as ocr_verified unless matched!
 */
export function verifyEvidenceAgainstOcr(
  fieldName: string,
  fieldValue: string | number | null,
  claimedEvidence: string | null | undefined,
  ocrText: string | null | undefined
): FieldEvidence {
  if (fieldValue === null || fieldValue === undefined || fieldValue === "") {
    return { verification_status: "ai_inferred", evidence: null, suspected_fabrication: false };
  }

  const trimmedOcr = (ocrText ?? "").trim();
  const trimmedQuote = (claimedEvidence ?? "").trim();

  if (!trimmedQuote) {
    return {
      verification_status: "ai_inferred",
      evidence: null,
      suspected_fabrication: false,
      ambiguity_note: "AI inferred this value without a direct quote — please verify.",
    };
  }

  // If no independent OCR text is available, be honest: unverified!
  if (trimmedOcr.replace(/\s+/g, "").length < 15) {
    return {
      verification_status: "unverified_model_quote",
      evidence: trimmedQuote.slice(0, 140),
      suspected_fabrication: false,
      ambiguity_note: "Could not independently verify quote — please check the image.",
    };
  }

  const normOcr = normalizeForMatch(trimmedOcr);
  const normQuote = normalizeForMatch(trimmedQuote);

  // Strict numeric check for amounts (never allow fuzzy 8<->3 swaps!)
  if (fieldName === "amount" && typeof fieldValue === "number") {
    const valStr = normalizeDigits(String(fieldValue));
    const quoteContainsNumber = normalizeDigits(normQuote).includes(valStr);
    const ocrContainsNumber = normalizeDigits(normOcr).includes(valStr);
    if (quoteContainsNumber && ocrContainsNumber) {
      return {
        verification_status: "ocr_verified",
        evidence: trimmedQuote.slice(0, 140),
        suspected_fabrication: false,
      };
    }
    return {
      verification_status: "unverified_model_quote",
      evidence: trimmedQuote.slice(0, 140),
      suspected_fabrication: !ocrContainsNumber,
      ambiguity_note: ocrContainsNumber
        ? "Quote formatting differs from OCR text — please confirm."
        : "Amount not found in OCR text — please verify directly on the image.",
    };
  }

  if (normOcr.includes(normQuote)) {
    return {
      verification_status: "ocr_verified",
      evidence: trimmedQuote.slice(0, 140),
      suspected_fabrication: false,
    };
  }

  return {
    verification_status: "unverified_model_quote",
    evidence: trimmedQuote.slice(0, 140),
    suspected_fabrication: true,
    ambiguity_note: "Quoted text did not match OCR output — please verify directly on the image.",
  };
}
