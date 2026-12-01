import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * M20 Claim-Check — buyer content is only stored encrypted (AES-256-GCM), and
 * only until the result is delivered and the retention period has passed.
 * Key: CLAIM_CHECK_DATA_KEY, 32 bytes base64. Rotating the key makes stored
 * open jobs unreadable — they then fail and are refunded, nothing leaks.
 */
export class Sealer {
  private readonly key: Buffer;

  constructor(keyBase64: string) {
    const key = Buffer.from(keyBase64, "base64");
    if (key.length !== 32) throw new Error("CLAIM_CHECK_DATA_KEY must be 32 bytes, base64-encoded");
    this.key = key;
  }

  seal(value: unknown): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
    return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64")}`;
  }

  open<T>(sealed: string): T {
    if (!sealed.startsWith("v1:")) throw new Error("unknown sealed format");
    const raw = Buffer.from(sealed.slice(3), "base64");
    const d = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8")) as T;
  }
}
