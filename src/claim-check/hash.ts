import { createHash } from "node:crypto";

/**
 * M20 Claim-Check — hashes for the Masumi network.
 *
 * MIP-004: the input hash is sha256 (lowercase hex) of
 *   identifier_from_purchaser + ";" + JCS(input_data)
 * and the output hash is sha256 of
 *   identifier_from_purchaser + ";" + <the raw result string>.
 * JCS is the JSON Canonicalization Scheme (RFC 8785). The buyer computes the same
 * input hash on its side, so the canonical form has to be exact.
 */

/** RFC 8785 canonical JSON: sorted keys (UTF-16 code units), ES number serialisation, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new TypeError("JCS: non-finite numbers are not allowed");
      // ECMAScript Number.prototype.toString is the serialisation RFC 8785 prescribes; -0 becomes "0".
      return Object.is(value, -0) ? "0" : String(value);
    case "string":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(",")}]`;
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        // Default sort compares UTF-16 code units, which is what RFC 8785 requires.
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
    }
    default:
      throw new TypeError(`JCS: unsupported type ${typeof value}`);
  }
}

const sha256Hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

export function inputHash(identifierFromPurchaser: string, inputData: unknown): string {
  return sha256Hex(`${identifierFromPurchaser};${canonicalJson(inputData)}`);
}

export function outputHash(identifierFromPurchaser: string, output: string): string {
  return sha256Hex(`${identifierFromPurchaser};${output}`);
}
