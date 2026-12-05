import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const DERIV_TOKEN_COOKIE = "purine_deriv";

function keyBytes() {
  const encoded = process.env.DERIV_TOKEN_ENCRYPTION_KEY;
  if (!encoded) throw new Error("DERIV_TOKEN_ENCRYPTION_KEY is not configured.");
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw new Error("DERIV_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  return key;
}

export function assertTokenEncryptionKey() { keyBytes(); }

export function sealDerivToken(token: string, expiresAt: number, subject: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify({ token, expiresAt, subject }), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

export function openDerivToken(value: string): { token: string; expiresAt: number; subject: string } | null {
  try {
    const payload = Buffer.from(value, "base64url");
    if (payload.length < 30 || payload.length > 8192) return null;
    const decipher = createDecipheriv("aes-256-gcm", keyBytes(), payload.subarray(0, 12));
    decipher.setAuthTag(payload.subarray(12, 28));
    const result = Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString("utf8");
    const parsed: unknown = JSON.parse(result);
    if (!parsed || typeof parsed !== "object" || !("token" in parsed) || !("expiresAt" in parsed) || !("subject" in parsed)) return null;
    const data = parsed as { token: unknown; expiresAt: unknown; subject: unknown };
    if (typeof data.token !== "string" || typeof data.expiresAt !== "number" || typeof data.subject !== "string") return null;
    if (data.expiresAt <= Date.now() || data.token.length > 4096) return null;
    return { token: data.token, expiresAt: data.expiresAt, subject: data.subject };
  } catch { return null; }
}
