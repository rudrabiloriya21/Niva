import { describe, expect, it } from "vitest";
import {
  isBlockedIpAddress,
  validatePushEndpointSyntax,
  validatePushKeys,
} from "@/lib/notifications/ssrf-guard";
import { sniffImageMagicBytes } from "@/lib/security/file-validation";
import { formatCurrency, localDateTimeToUtcIso } from "@/lib/format";

describe("push SSRF guard", () => {
  it("blocks private, loopback, metadata, CGNAT, and IPv4-mapped IPv6 addresses", () => {
    const blocked = [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.0.1",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fc00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
    ];
    for (const ip of blocked) {
      expect(isBlockedIpAddress(ip), ip).toBe(true);
    }
    expect(isBlockedIpAddress("142.250.195.234")).toBe(false);
  });

  it("rejects non-HTTPS, raw IP literals, custom ports, and embedded credentials", () => {
    expect(() => validatePushEndpointSyntax("http://fcm.googleapis.com/send")).toThrow();
    expect(() => validatePushEndpointSyntax("https://127.0.0.1/send")).toThrow();
    expect(() => validatePushEndpointSyntax("https://user:pass@fcm.googleapis.com/send")).toThrow();
    expect(() => validatePushEndpointSyntax("https://fcm.googleapis.com:8443/send")).toThrow();
    expect(() => validatePushEndpointSyntax("https://localhost/send")).toThrow();
    const valid = validatePushEndpointSyntax("https://fcm.googleapis.com/fcm/send/abc123");
    expect(valid.knownProvider).toBe(true);
  });

  it("validates P-256 p256dh and auth byte lengths", () => {
    const validPub = Buffer.alloc(65, 1);
    validPub[0] = 0x04;
    const validAuth = Buffer.alloc(16, 2);
    expect(validatePushKeys(validPub.toString("base64url"), validAuth.toString("base64url"))).toBe(
      true
    );
    expect(validatePushKeys("too-short", "also-short")).toBe(false);
  });
});

describe("file magic-byte validation", () => {
  it("accepts JPEG/PNG/WebP and rejects spoofed PDF/HTML", () => {
    expect(sniffImageMagicBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))?.mimeType).toBe("image/jpeg");
    expect(sniffImageMagicBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))?.mimeType).toBe("image/png");
    expect(sniffImageMagicBytes(Buffer.from("RIFF1234WEBPxxxx"))?.mimeType).toBe("image/webp");
    expect(sniffImageMagicBytes(Buffer.from("%PDF-1.7 fake image"))).toBeNull();
    expect(sniffImageMagicBytes(Buffer.from("<html><script>alert(1)</script></html>"))).toBeNull();
  });
});

describe("India-first formatting and timezone conversion", () => {
  it("formats INR with Indian grouping and converts IST to UTC accurately", () => {
    expect(formatCurrency(123456)).toContain("1,23,456");
    // 09:00 IST = 03:30 UTC
    expect(localDateTimeToUtcIso("2027-01-18", "09:00", "Asia/Kolkata")).toBe(
      "2027-01-18T03:30:00.000Z"
    );
    expect(localDateTimeToUtcIso("2027-02-31", "09:00", "Asia/Kolkata")).toBeNull();
  });
});
