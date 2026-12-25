import crypto from "node:crypto"

/** Return a stable SHA-256 identity for a source file or of the exact embedding input. */
export const contentHash = (content: string | Uint8Array): string =>
  crypto.createHash("sha256").update(content).digest("hex")
