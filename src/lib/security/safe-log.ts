/**
 * Zero-PII structured logger.
 * Only allows explicitly safe operational keys — never logs document text,
 * filenames, emails, summaries, evidence quotes, API keys, or push secrets.
 */
export interface SafeLogFields {
  event: string;
  requestId?: string;
  itemId?: string;
  actionId?: string;
  notificationId?: string;
  subscriptionId?: string;
  provider?: string;
  engine?: string;
  status?: string;
  errorCode?: string;
  httpStatus?: number;
  durationMs?: number;
  promptTokens?: number;
  completionTokens?: number;
  knownProvider?: boolean;
  count?: number;
}

const ALLOWED_KEYS: ReadonlySet<keyof SafeLogFields> = new Set([
  "event",
  "requestId",
  "itemId",
  "actionId",
  "notificationId",
  "subscriptionId",
  "provider",
  "engine",
  "status",
  "errorCode",
  "httpStatus",
  "durationMs",
  "promptTokens",
  "completionTokens",
  "knownProvider",
  "count",
]);

function sanitize(fields: SafeLogFields): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {
    ts: new Date().toISOString(),
  };
  for (const key of ALLOWED_KEYS) {
    const val = fields[key];
    if (val === undefined) continue;
    if (typeof val === "string") {
      out[key] = val.slice(0, 120);
    } else if (typeof val === "number" || typeof val === "boolean") {
      out[key] = val;
    }
  }
  return out;
}

export function logInfo(fields: SafeLogFields): void {
  console.info(JSON.stringify({ level: "info", ...sanitize(fields) }));
}

export function logWarn(fields: SafeLogFields): void {
  console.warn(JSON.stringify({ level: "warn", ...sanitize(fields) }));
}

export function logError(fields: SafeLogFields): void {
  console.error(JSON.stringify({ level: "error", ...sanitize(fields) }));
}
