import dns from "node:dns";
import net from "node:net";

const KNOWN_PUSH_HOST_SUFFIXES = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
  "wns.windows.com",
  "push.samsungosp.com",
];

/**
 * Checks whether an IPv4 or IPv6 address belongs to any private, loopback,
 * link-local, metadata, CGNAT, multicast, or reserved range.
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  const family = net.isIP(ip);
  if (family === 0) return true;

  if (family === 4) {
    return isBlockedIpv4(ip);
  }

  // Handle IPv4-mapped IPv6: ::ffff:a.b.c.d or ::ffff:xxxx:yyyy
  if (ip.startsWith("::ffff:")) {
    const tail = ip.slice(7);
    if (net.isIP(tail) === 4) return isBlockedIpv4(tail);
    const hexParts = tail.split(":");
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isBlockedIpv4(ipv4);
      }
    }
    return true;
  }

  // Unspecified (::) and loopback (::1)
  if (ip === "::" || ip === "0:0:0:0:0:0:0:0" || ip === "::1" || ip === "0:0:0:0:0:0:0:1") {
    return true;
  }

  // Extract first 16-bit group for prefix checks
  const firstGroup = parseInt(ip.split(":")[0] || "0", 16);
  if (!Number.isFinite(firstGroup)) return true;

  // Unique local addresses: fc00::/7
  if ((firstGroup & 0xfe00) === 0xfc00) return true;
  // Link-local unicast: fe80::/10
  if ((firstGroup & 0xffc0) === 0xfe80) return true;
  // Multicast: ff00::/8
  if ((firstGroup & 0xff00) === 0xff00) return true;
  // Documentation: 2001:db8::/32
  if (ip.startsWith("2001:db8:") || ip.startsWith("2001:0db8:")) return true;

  return false;
}

function isBlockedIpv4(ip: string): boolean {
  const octets = ip.split(".").map(Number);
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (Loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Link-local / Cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

export interface ValidatedPushEndpoint {
  url: URL;
  hostname: string;
  knownProvider: boolean;
}

export function validatePushEndpointSyntax(endpoint: string): ValidatedPushEndpoint {
  if (!endpoint || endpoint.length < 12 || endpoint.length > 2048) {
    throw new Error("invalid_endpoint_length");
  }

  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("invalid_endpoint_url");
  }

  if (url.protocol !== "https:") {
    throw new Error("endpoint_must_be_https");
  }
  if (url.username || url.password) {
    throw new Error("endpoint_credentials_forbidden");
  }
  if (url.port && url.port !== "443") {
    throw new Error("endpoint_port_forbidden");
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || net.isIP(host) !== 0) {
    throw new Error("endpoint_ip_literal_forbidden");
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error("endpoint_internal_host_forbidden");
  }

  const knownProvider = KNOWN_PUSH_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  );

  return { url, hostname: host, knownProvider };
}

/**
 * Resolves DNS and ensures EVERY returned A/AAAA record is a public unicast IP.
 * Returns the first safe pinned address for connect-time socket pinning.
 */
export async function resolveAndValidatePushHost(
  hostname: string
): Promise<{ address: string; family: 4 | 6 }> {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error("dns_resolution_empty");
  }

  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      throw new Error("endpoint_blocked_ip");
    }
  }

  const first = records[0];
  return {
    address: first.address,
    family: first.family === 6 ? 6 : 4,
  };
}

/**
 * Validates Web Push base64url key byte lengths:
 * - p256dh: 65-byte uncompressed P-256 point starting with 0x04
 * - auth: 16-byte authentication secret
 */
export function validatePushKeys(p256dh: string, auth: string): boolean {
  try {
    const pub = Buffer.from(p256dh, "base64url");
    const secret = Buffer.from(auth, "base64url");
    if (pub.length !== 65 || pub[0] !== 0x04) return false;
    if (secret.length !== 16) return false;
    return true;
  } catch {
    return false;
  }
}
