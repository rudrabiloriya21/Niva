import "server-only";
import https from "node:https";
import webpush from "web-push";
import { getServerEnv } from "../env";
import {
  resolveAndValidatePushHost,
  validatePushEndpointSyntax,
} from "./ssrf-guard";

export interface PushDeliveryOutcome {
  outcome: "sent" | "ambiguous" | "retryable_error" | "permanent_error" | "gone";
  httpStatus?: number;
  errorCode?: string;
}

export interface PushPayload {
  notificationId: string;
  actionId: string;
  title: string;
  body: string;
  delayed?: boolean;
}

/**
 * Sends a single encrypted Web Push message using webpush.generateRequestDetails()
 * over Node https.request with:
 * - Connect-time DNS IP pinning (prevents DNS rebinding TOCTOU)
 * - Private/reserved/metadata IP blocking
 * - ZERO HTTP redirect following
 * - 8s socket/request timeout & 4 KB response body cap
 */
export async function sendSecureWebPush(
  subscription: { endpoint: string; p256dh: string; auth: string },
  payload: PushPayload
): Promise<PushDeliveryOutcome> {
  const env = getServerEnv();
  if (!env.vapidPublicKey || !env.vapidPrivateKey) {
    return { outcome: "permanent_error", errorCode: "vapid_not_configured" };
  }

  let validatedHostname: string;
  try {
    validatedHostname = validatePushEndpointSyntax(subscription.endpoint).hostname;
  } catch (err) {
    return {
      outcome: "permanent_error",
      errorCode: err instanceof Error ? err.message : "invalid_endpoint",
    };
  }

  let pinned: { address: string; family: 4 | 6 };
  try {
    pinned = await resolveAndValidatePushHost(validatedHostname);
  } catch (err) {
    return {
      outcome: "permanent_error",
      errorCode: err instanceof Error ? err.message : "dns_blocked",
    };
  }

  let requestDetails: webpush.RequestDetails;
  try {
    requestDetails = webpush.generateRequestDetails(
      {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      },
      JSON.stringify(payload),
      {
        TTL: 3600,
        urgency: "high",
        vapidDetails: {
          subject: env.vapidSubject,
          publicKey: env.vapidPublicKey,
          privateKey: env.vapidPrivateKey,
        },
      }
    );
  } catch {
    return { outcome: "permanent_error", errorCode: "encrypt_failed" };
  }

  const targetUrl = new URL(requestDetails.endpoint);

  return new Promise<PushDeliveryOutcome>((resolve) => {
    let settled = false;
    let requestSent = false;

    const finish = (result: PushDeliveryOutcome) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = https.request(
      {
        protocol: "https:",
        hostname: targetUrl.hostname,
        port: 443,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: requestDetails.method,
        headers: requestDetails.headers,
        timeout: 8000,
        // Pin socket strictly to the validated IP (defeats DNS rebinding)
        lookup: (_hostname, _opts, cb) => {
          cb(null, pinned.address, pinned.family);
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        let readBytes = 0;
        res.on("data", (chunk: Buffer) => {
          readBytes += chunk.length;
          if (readBytes > 4096) res.destroy();
        });
        res.on("end", () => {
          if (status >= 200 && status < 300) {
            finish({ outcome: "sent", httpStatus: status });
          } else if (status === 404 || status === 410) {
            finish({ outcome: "gone", httpStatus: status, errorCode: `http_${status}` });
          } else if (status === 429 || status >= 500) {
            finish({ outcome: "retryable_error", httpStatus: status, errorCode: `http_${status}` });
          } else if (status >= 300 && status < 400) {
            // Never follow redirects (SSRF defense)
            finish({ outcome: "permanent_error", httpStatus: status, errorCode: "redirect_blocked" });
          } else {
            finish({ outcome: "permanent_error", httpStatus: status, errorCode: `http_${status}` });
          }
        });
      }
    );

    req.on("timeout", () => {
      req.destroy();
      finish({
        outcome: requestSent ? "ambiguous" : "retryable_error",
        errorCode: "request_timeout",
      });
    });

    req.on("error", () => {
      finish({
        outcome: requestSent ? "ambiguous" : "retryable_error",
        errorCode: "network_error",
      });
    });

    if (requestDetails.body) {
      req.write(requestDetails.body);
    }
    requestSent = true;
    req.end();
  });
}
