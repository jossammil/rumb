// Password-based authenticated encryption for exported .story.html files
// using Web Crypto (PBKDF2-SHA256 + AES-GCM-256) over a gzipped JSON payload.
// Pure (no DOM, works in Node 20+ and browsers): unit-tested in tests/story.test.js.
import { base64ToBytes, bytesToBase64, gunzipBytes, gzipBytes } from "./media.js";

export const CRYPTO_VERSION = 1;
export const PBKDF2_ITERATIONS = 600000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function getCrypto() {
  const c = globalThis.crypto;
  if (!c?.subtle || !c?.getRandomValues) {
    throw new Error("Web Crypto is unavailable in this browser context.");
  }
  return c;
}

async function deriveKey(passphrase, salt, iterations, usages) {
  const c = getCrypto();
  const baseKey = await c.subtle.importKey("raw", encoder.encode(String(passphrase)), "PBKDF2", false, ["deriveKey"]);
  return c.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

/**
 * Encrypts a serializable story payload (`{ story, assets }`) with `passphrase`.
 * Returns a JSON-safe envelope with base64 salt, iv, and ciphertext.
 */
export async function encryptPayload(payload, passphrase, { iterations = PBKDF2_ITERATIONS } = {}) {
  const pass = String(passphrase ?? "");
  if (!pass) throw new Error("Enter a passphrase to protect this story.");
  const c = getCrypto();
  const salt = c.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = c.getRandomValues(new Uint8Array(IV_BYTES));
  const plain = await gzipBytes(JSON.stringify(payload));
  const key = await deriveKey(pass, salt, iterations, ["encrypt"]);
  const cipher = new Uint8Array(await c.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  return {
    v: CRYPTO_VERSION,
    alg: "AES-GCM",
    kdf: "PBKDF2-SHA256",
    iter: iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    data: bytesToBase64(cipher),
  };
}

/**
 * Decrypts an encrypted story envelope with `passphrase`.
 * Throws `"Incorrect passphrase."` when authentication fails.
 */
export async function decryptPayload(envelope, passphrase) {
  if (!envelope || envelope.v !== CRYPTO_VERSION || envelope.alg !== "AES-GCM" || envelope.kdf !== "PBKDF2-SHA256") {
    throw new Error("Unsupported encrypted story format.");
  }
  const pass = String(passphrase ?? "");
  if (!pass) throw new Error("Enter the passphrase.");
  const c = getCrypto();
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const cipher = base64ToBytes(envelope.data);
  const iterations = Math.max(1000, Math.min(2000000, Number(envelope.iter) || PBKDF2_ITERATIONS));
  const key = await deriveKey(pass, salt, iterations, ["decrypt"]);
  let plainGz;
  try {
    plainGz = new Uint8Array(await c.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher));
  } catch {
    throw new Error("Incorrect passphrase.");
  }
  const jsonBytes = await gunzipBytes(plainGz);
  return JSON.parse(decoder.decode(jsonBytes));
}
