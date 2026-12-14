import crypto from 'node:crypto';
import net from 'node:net';

// Derives a 32-byte AES-256 key from ENCRYPTION_KEY env var or a fallback per-process secret.
// Never exposes keys to logs or browser responses.
let ephemeralFallbackKey: Buffer | null = null;

function getEncryptionKeyBuffer(): Buffer {
  const raw = process.env.ENCRYPTION_KEY?.trim() || '';
  if (raw.length === 64 && /^[0-9a-fA-F]+$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  if (raw.length > 0) {
    return crypto.createHash('sha256').update(raw).digest();
  }
  if (!ephemeralFallbackKey) {
    // Deterministic per-machine local dev key derived from secret salt only when ENCRYPTION_KEY is not set
    ephemeralFallbackKey = crypto
      .createHash('sha256')
      .update(`glide-local-dev:${process.cwd()}:${process.env.SESSION_SECRET || 'dev'}`)
      .digest();
  }
  return ephemeralFallbackKey;
}

export function isEncryptionKeyConfigured(): boolean {
  const raw = process.env.ENCRYPTION_KEY?.trim() || '';
  return raw.length >= 32;
}

export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const key = getEncryptionKeyBuffer();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function getFallbackKeyBuffers(): Buffer[] {
  const secretSuffix = process.env.SESSION_SECRET || 'dev';
  const cwds = Array.from(new Set([process.cwd(), '/workspace', '/app', '/app/applet']));
  const suffixes = Array.from(new Set([secretSuffix, 'dev']));
  const buffers: Buffer[] = [];
  for (const cwd of cwds) {
    for (const s of suffixes) {
      buffers.push(crypto.createHash('sha256').update(`glide-local-dev:${cwd}:${s}`).digest());
    }
  }
  return buffers;
}

export function decryptSecret(ciphertext: string): string {
  if (!ciphertext) return '';
  const parts = ciphertext.split(':');
  if (parts.length !== 3) return '';
  const iv = Buffer.from(parts[0], 'hex');
  const tag = Buffer.from(parts[1], 'hex');
  const encrypted = Buffer.from(parts[2], 'hex');

  const keysToTry: Buffer[] = [getEncryptionKeyBuffer()];
  if (!process.env.ENCRYPTION_KEY?.trim()) {
    keysToTry.push(...getFallbackKeyBuffers());
  } else {
    // Also permit legacy /workspace dev key if an admin migrated DB from default setup
    keysToTry.push(crypto.createHash('sha256').update('glide-local-dev:/workspace:dev').digest());
  }

  for (const key of keysToTry) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const out = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
      if (out.length > 0) return out;
    } catch {
      // Try next candidate key buffer
    }
  }
  return '';
}

export function canDecryptSecret(ciphertext: string): boolean {
  if (!ciphertext) return false;
  return decryptSecret(ciphertext).length > 0;
}

export function parseSessionCookie(cookieHeader: string | undefined, cookieName = 'glide_session'): string {
  if (!cookieHeader) return '';
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name === cookieName) {
      const val = part.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return '';
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const expected = Buffer.from(keyHex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function generateSessionToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function newId(): string {
  return crypto.randomUUID();
}

function isPrivateOrLoopbackIPv4(ip: string): boolean {
  const octets = ip.split('.').map(Number);
  if (octets.length !== 4 || octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function validateExternalHttpUrl(rawUrl: string): URL {
  const normalized = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
  const parsed = new URL(normalized);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are permitted.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    process.env.GLIDE_TEST_MODE === '1' &&
    process.env.GLIDE_ALLOW_LOCALHOST_CRAWL === '1' &&
    (host === '127.0.0.1' || host === 'localhost')
  ) {
    return parsed;
  }
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '::1' ||
    host === '[::1]'
  ) {
    throw new Error('Private or loopback hostnames are not permitted.');
  }
  const ipVersion = net.isIP(host.replace(/^\[|\]$/g, ''));
  if (ipVersion === 4 && isPrivateOrLoopbackIPv4(host)) {
    throw new Error('Private IPv4 addresses are not permitted.');
  }
  if (ipVersion === 6) {
    const clean = host.replace(/^\[|\]$/g, '');
    if (clean === '::1' || clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) {
      throw new Error('Private IPv6 addresses are not permitted.');
    }
  }
  return parsed;
}

export function signTrackingToken(payload: string): string {
  const encodedPayload = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getEncryptionKeyBuffer())
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${sig}`;
}

export function verifyTrackingToken(token: string): string | null {
  const trimmed = String(token || '').trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) return null;
  const encodedPayload = trimmed.slice(0, dotIdx);
  const providedSig = trimmed.slice(dotIdx + 1);
  if (!encodedPayload || !providedSig) return null;
  try {
    const expectedSig = crypto
      .createHmac('sha256', getEncryptionKeyBuffer())
      .update(encodedPayload)
      .digest('base64url');
    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    return payload || null;
  } catch {
    return null;
  }
}

export function validateSafeRedirectUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

