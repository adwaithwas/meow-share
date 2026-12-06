import type { WorkerEnv } from "../env";
import { ApiError } from "../errors";

/**
 * Owner-recoverable share tokens.
 *
 * Public lookup always uses the SHA-256 hash (`token_hash`); this module
 * maintains a separate AES-256-GCM ciphertext (`token_encrypted`) so the
 * authenticated owner can be shown their own link again. The ciphertext is
 * never exposed to anonymous callers.
 *
 * Key material comes from SHARE_TOKEN_KEY (base64 of 32 bytes, or 64 hex
 * chars). Missing/rotated keys degrade gracefully on read (decrypt → null,
 * the UI offers regeneration) but fail loudly on mint so links are never
 * silently unrecoverable.
 */

const IV_BYTES = 12;
const KEY_BYTES = 32;

function keyBytes(env: WorkerEnv): Uint8Array<ArrayBuffer> | null {
  const raw = env.SHARE_TOKEN_KEY?.trim();
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    const bytes = new Uint8Array(KEY_BYTES);
    for (let i = 0; i < KEY_BYTES; i++) {
      bytes[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  }
  try {
    const bin = atob(raw);
    if (bin.length !== KEY_BYTES) return null;
    const bytes = new Uint8Array(KEY_BYTES);
    for (let i = 0; i < KEY_BYTES; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function importKey(env: WorkerEnv, forEncryption: boolean): Promise<CryptoKey> {
  const key = keyBytes(env);
  if (!key) {
    throw new ApiError(
      500,
      "SHARE_KEY_MISSING",
      "Share link encryption is not configured on the server.",
    );
  }
  return crypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, [
    forEncryption ? "encrypt" : "decrypt",
  ]);
}

/** Encrypt a raw share token for owner recovery. Throws when unconfigured. */
export async function encryptShareToken(
  env: WorkerEnv,
  rawToken: string,
): Promise<string> {
  const key = await importKey(env, true);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(rawToken),
  );
  const out = new Uint8Array(IV_BYTES + ciphertext.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(ciphertext), IV_BYTES);
  let binary = "";
  for (const byte of out) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Decrypt a stored ciphertext back to the raw token. Returns null when the
 * blob is absent, the key is missing/rotated, or decryption fails — callers
 * treat null as "legacy link, not recoverable" and never surface an error
 * for it (the public hash-based link keeps working either way).
 */
export async function decryptShareToken(
  env: WorkerEnv,
  blob: string | null,
): Promise<string | null> {
  if (!blob) return null;
  const key = keyBytes(env);
  if (!key) return null;
  try {
    const data = Uint8Array.from(atob(blob), (c) => c.charCodeAt(0));
    if (data.length <= IV_BYTES) return null;
    const cryptoKey = await crypto.subtle.importKey("raw", key, {
      name: "AES-GCM",
    }, false, ["decrypt"]);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: data.slice(0, IV_BYTES) },
      cryptoKey,
      data.slice(IV_BYTES),
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    return null;
  }
}
