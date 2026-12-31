import { describe, expect, it } from "vitest";
import { parseDocumentDeterministically } from "@/lib/extraction/deterministic-parser";
import { verifyEvidenceAgainstOcr } from "@/lib/extraction/evidence-matcher";

describe("deterministic Indian document parser", () => {
  it("extracts BESCOM electricity bill amount, due date, consumer ref, and evidence", () => {
    const ocr = `
      BESCOM Electricity Bill
      Consumer No: 1234567890
      Bill Date: 01 Jan 2027
      Total Payable: Rs. 2,480.00
      Due Date: 18 Jan 2027
      Payable After Due Date: Rs. 2,580.00
    `;
    const result = parseDocumentDeterministically(ocr, {
      referenceDateIso: "2027-01-05",
      timeZone: "Asia/Kolkata",
    });

    expect(result.category).toBe("bill");
    expect(result.sender_or_vendor).toBe("BESCOM");
    expect(result.amount).toBe(2480);
    expect(result.due_date).toBe("2027-01-18");
    expect(result.document_date).toBe("2027-01-01");
    expect(result.reference_number).toBe("1234567890");
    expect(result.field_metadata.amount?.verification_status).toBe("ocr_verified");
    expect(result.suggested_actions.length).toBe(1);
    expect(result.needs_clarification).toBe(false);
  });

  it("flags ambiguous Indian slash dates (04/05/2027)", () => {
    const ocr = `
      School Fee Notice
      Term Fee Payable: ₹12,500
      Last Date: 04/05/2027
    `;
    const result = parseDocumentDeterministically(ocr, {
      referenceDateIso: "2027-01-01",
      timeZone: "Asia/Kolkata",
    });

    expect(result.category).toBe("school");
    expect(result.amount).toBe(12500);
    expect(result.due_date).toBe("2027-05-04");
    expect(result.field_metadata.due_date?.verification_status).toBe("unverified_model_quote");
    expect(result.needs_clarification).toBe(true);
  });

  it("rejects impossible calendar dates like 31/02/2027", () => {
    const ocr = `
      Broadband Bill
      Amount Due: ₹999
      Due Date: 31/02/2027
    `;
    const result = parseDocumentDeterministically(ocr, {
      referenceDateIso: "2027-01-01",
    });

    expect(result.due_date).toBeNull();
    expect(result.needs_clarification).toBe(true);
  });

  it("handles unreadable or blank OCR gracefully without inventing values", () => {
    const result = parseDocumentDeterministically("   ...   ");
    expect(result.is_readable).toBe(false);
    expect(result.amount).toBeNull();
    expect(result.due_date).toBeNull();
    expect(result.needs_clarification).toBe(true);
    expect(result.suggested_actions).toHaveLength(0);
  });
});

describe("evidence verification matcher", () => {
  it("flags fabricated AI quote as suspected_fabrication", () => {
    const ocr = "MSEDCL Bill Total Payable Rs. 1,450.00 Due 20 Jan 2027";
    const res = verifyEvidenceAgainstOcr("amount", 9999, "Total Payable Rs. 9,999.00", ocr);
    expect(res.verification_status).toBe("unverified_model_quote");
    expect(res.suspected_fabrication).toBe(true);
  });

  it("verifies exact numeric match against OCR text", () => {
    const ocr = "MSEDCL Bill Total Payable ₹1,450.00 Due 20 Jan 2027";
    const res = verifyEvidenceAgainstOcr("amount", 1450, "Total Payable ₹1,450.00", ocr);
    expect(res.verification_status).toBe("ocr_verified");
    expect(res.suspected_fabrication).toBe(false);
  });

  it("never marks quote verified when OCR text is unavailable", () => {
    const res = verifyEvidenceAgainstOcr("amount", 1450, "Total: ₹1,450", null);
    expect(res.verification_status).toBe("unverified_model_quote");
  });
});
