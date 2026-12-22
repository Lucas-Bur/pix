import crypto from "node:crypto"

/** Stable chunk identity from its file and location, usually `start:end` offsets. */
export const chunkId = (file: string, location: string): string =>
  crypto.createHash("sha1").update(`${file}:${location}`).digest("hex").slice(0, 12)
