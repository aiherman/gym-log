/**
 * Auth 相关工具：密码 PBKDF2 hash、session token、AES-GCM 加密超猩 token
 */

const ITERATIONS = 100_000;

export async function hashPassword(password: string): Promise<{ hash: string; salt: string }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt);
  return { hash: bufToBase64(hash), salt: bufToBase64(salt) };
}

export async function verifyPassword(password: string, hashB64: string, saltB64: string): Promise<boolean> {
  const salt = base64ToBuf(saltB64);
  const hash = await pbkdf2(password, salt);
  const expected = base64ToBuf(hashB64);
  return constantTimeEqual(hash, expected);
}

async function pbkdf2(password: string, salt: BufferSource): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS },
    keyMaterial,
    256,
  );
  return new Uint8Array(bits);
}

export function generateSessionToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return "sess_" + Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function generateInviteCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 去除易混淆字符
  const b = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(b).map((x) => chars[x % chars.length]).join("");
}

export function uuid(): string {
  return crypto.randomUUID();
}

export async function encryptSmcToken(plaintext: string, keyB64: string): Promise<{ ciphertext: string; iv: string }> {
  const key = await importAesKey(keyB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(plaintext));
  return { ciphertext: bufToBase64(new Uint8Array(ct)), iv: bufToBase64(iv) };
}

export async function decryptSmcToken(ctB64: string, ivB64: string, keyB64: string): Promise<string> {
  const key = await importAesKey(keyB64);
  const iv = base64ToBuf(ivB64);
  const ct = base64ToBuf(ctB64);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return new TextDecoder().decode(pt);
}

async function importAesKey(keyB64: string): Promise<CryptoKey> {
  const raw = base64ToBuf(keyB64);
  if (raw.length !== 32) throw new Error("SMC_TOKEN_KEY must be 32 bytes (base64)");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

function bufToBase64(buf: Uint8Array): string {
  let s = "";
  for (const b of buf) s += String.fromCharCode(b);
  return btoa(s);
}

function base64ToBuf(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const buf = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf;
}
