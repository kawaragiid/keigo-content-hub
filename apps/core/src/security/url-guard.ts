import crypto from 'node:crypto';
import net from 'node:net';

const PRIVATE_HOSTNAME_SUFFIXES = ['.local', '.internal', '.localhost', '.arpa'];

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  let ip = ipRaw.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }

  // Handle IPv4-mapped IPv6 addresses (dotted ::ffff:127.0.0.1 or Node URL hex ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const rest = ip.slice('::ffff:'.length);
    if (net.isIPv4(rest)) {
      ip = rest;
    } else {
      const hexParts = rest.split(':');
      if (hexParts.length === 2 && hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        ip = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
    }
  }

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a >= 224) return true; // multicast/reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // Unique local fc00::/7
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    return false;
  }

  return false;
}

export function assertSafeOutboundUrl(
  rawUrl: string,
  options?: { allowPrivate?: boolean },
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`URL tidak valid: ${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Skema URL ditolak (${parsed.protocol}); hanya http/https yang diizinkan.`);
  }

  if (!options?.allowPrivate) {
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '0.0.0.0' ||
      PRIVATE_HOSTNAME_SUFFIXES.some((s) => hostname.endsWith(s))
    ) {
      throw new Error(`Host internal/loopback ditolak untuk SSRF guard: ${hostname}`);
    }

    const unbracketed =
      hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
    if (net.isIP(unbracketed) && isPrivateOrReservedIp(unbracketed)) {
      throw new Error(`IP privat/terlarang ditolak untuk SSRF guard: ${unbracketed}`);
    }
  }

  return parsed;
}

export function safeCompareSecret(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

const NESTED_QUANTIFIER_RX = /(\([^)]*[+*?][^)]*\)|\[[^\]]+\][+*?]|\\w[+*])\s*[+*?{]/;

export function isSafeRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > 120) return false;
  if (NESTED_QUANTIFIER_RX.test(pattern)) return false;
  return true;
}
