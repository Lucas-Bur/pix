import { expect, test } from "@effect/vitest"
import { afterEach, vi } from "vitest"

import { DownloadError, openDownload } from "./pinned-file.js"

const url = "https://example.com/model.gguf"
const open = (fetchUrl: typeof fetch) => {
  vi.stubGlobal("fetch", fetchUrl)
  return openDownload(url, new AbortController().signal)
}
afterEach(() => vi.unstubAllGlobals())

test("a failed download names the address and the reason behind 'fetch failed'", async () => {
  const failure = open(() =>
    Promise.reject(new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND") })),
  )
  await expect(failure).rejects.toBeInstanceOf(DownloadError)
  await expect(failure).rejects.toThrow(`Could not download ${url}: getaddrinfo ENOTFOUND`)
})

test("a rejected download names the HTTP status", async () => {
  const failure = open(() => Promise.resolve(new Response("", { status: 407 })))
  await expect(failure).rejects.toThrow("HTTP 407")
})
