import assert from "node:assert/strict";
import test from "node:test";
import {
  constantTimeEqual,
  decryptSmcToken,
  encryptSmcToken,
  generateInviteCode,
  generateSessionToken,
  hashPassword,
  verifyPassword,
} from "../src/lib/auth";

test("hashPassword and verifyPassword validate matching and mismatching passwords", async () => {
  const { hash, salt } = await hashPassword("MySecretPass123");
  assert.equal(await verifyPassword("MySecretPass123", hash, salt), true);
  assert.equal(await verifyPassword("WrongPassword", hash, salt), false);
});

test("encryptSmcToken and decryptSmcToken round-trip AES-GCM payload", async () => {
  const keyBytes = new Uint8Array(32).fill(7);
  const keyB64 = btoa(String.fromCharCode(...keyBytes));
  const plaintext = "sm_cli_test_token_abcdef123456";

  const { ciphertext, iv } = await encryptSmcToken(plaintext, keyB64);
  assert.notEqual(ciphertext, plaintext);
  const decrypted = await decryptSmcToken(ciphertext, iv, keyB64);
  assert.equal(decrypted, plaintext);
});

test("generateSessionToken and generateInviteCode adhere to expected formats", () => {
  const tok = generateSessionToken();
  assert.match(tok, /^sess_[a-f0-9]{64}$/);

  const code = generateInviteCode();
  assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/);
});

test("constantTimeEqual compares byte arrays safely", () => {
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])), true);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])), false);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])), false);
});
