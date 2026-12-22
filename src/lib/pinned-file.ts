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

/** A file could not be downloaded, with advice for the usual reasons. */
export class DownloadError extends Error {
  constructor(url: string, cause: unknown) {
    const root = cause instanceof Error && cause.cause instanceof Error ? cause.cause : cause
    const reason = root instanceof Error ? root.message || root.name : String(root)
    super(
      `Could not download ${url}: ${reason}\nCheck the network connection. For a company proxy or its certificate, see https://github.com/Lucas-Bur/pix/blob/main/docs/llama-cpp.md#proxies-and-certificates`,
      { cause },
    )
  }
}

/** Open a download and fail with the address and the actual reason. */
export const openDownload = async (url: string, signal: AbortSignal, fetchUrl = fetch) => {
  try {
    const response = await fetchUrl(url, { signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response
  } catch (cause) {
    throw signal.aborted ? cause : new DownloadError(url, cause)
  }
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
    const { body } = await openDownload(url, signal)
    if (!body) throw new DownloadError(url, "The response is empty")
    await pipeline(Readable.fromWeb(body), createWriteStream(temporary), { signal })
    await verifyFile(temporary, hash, signal)
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}
