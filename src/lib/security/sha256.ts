import crypto from "node:crypto";

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function hashAuditUserId(userId: string, salt: string): string {
  return sha256Hex(`${salt}:${userId}`);
}
