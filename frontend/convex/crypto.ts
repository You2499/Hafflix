/**
 * Web Crypto PBKDF2-HMAC-SHA256 Implementation & Constant-Time Utilities.
 * Compatible with pure Convex V8 runtime and modern browsers.
 */

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

const ITERATIONS = 100000;
const KEY_LEN_BITS = 256;

export interface HashResult {
  hash: string;
  salt: string;
  iterations: number;
}

/**
 * Derives a PBKDF2-HMAC-SHA256 hash from a plain text password and salt.
 */
export async function hashPassword(password: string, existingSaltHex?: string): Promise<HashResult> {
  const enc = new TextEncoder();
  const saltBytes = existingSaltHex
    ? hexToBytes(existingSaltHex)
    : crypto.getRandomValues(new Uint8Array(32)); // 256-bit salt

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: saltBytes as unknown as BufferSource,
      iterations: ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    KEY_LEN_BITS
  );

  return {
    hash: bytesToHex(new Uint8Array(derivedBits)),
    salt: bytesToHex(saltBytes),
    iterations: ITERATIONS,
  };
}

/**
 * Validates a candidate password against an existing hash and salt.
 */
export async function verifyPassword(
  candidate: string,
  existingHashHex: string,
  existingSaltHex: string
): Promise<boolean> {
  const { hash: computedHash } = await hashPassword(candidate, existingSaltHex);
  return constantTimeCompare(computedHash, existingHashHex);
}

/**
 * Constant-time comparison between two hex strings to resist timing attacks.
 */
export function constantTimeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}
