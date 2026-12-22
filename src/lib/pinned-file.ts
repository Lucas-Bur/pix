import { createHash, randomUUID } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { access, rename, rm } from "node:fs/promises"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"

/** Whether a file or directory exists. */
export const pathExists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

/** Fail unless the file has the expected SHA-256. */
export const verifyFile = async (path: string, expected: string, signal: AbortSignal) => {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk)
  if (hash.digest("hex") !== expected) throw new Error(`Unexpected SHA-256 for ${path}`)
}

/** Fetch a pinned file once. It only reaches `path` after its hash matched. */
export const ensurePinnedFile = async (
  path: string,
  url: string,
  hash: string,
  signal: AbortSignal,
) => {
  if (await pathExists(path)) return
  const temporary = `${path}.${randomUUID()}.part`
  try {
    const response = await fetch(url, { signal })
    if (!response.ok || !response.body)
      throw new Error(`Download failed (${response.status}): ${url}`)
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary), { signal })
    await verifyFile(temporary, hash, signal)
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}
