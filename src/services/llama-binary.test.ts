import { join } from "node:path"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { findLlamaServer } from "./llama-binary.js"

const fake = vi.hoisted(() => ({
  files: new Set<string>(),
  archives: [] as string[],
  commands: [] as string[],
  smi: null as string | null,
}))

vi.mock("node:fs/promises", () => ({
  access: async (path: string) => {
    if (!fake.files.has(path)) throw new Error("Missing file")
  },
  mkdir: async () => {},
  rename: async (from: string, to: string) => {
    for (const path of fake.files)
      if (path.startsWith(from)) {
        fake.files.delete(path)
        fake.files.add(path.replace(from, to))
      }
  },
  rm: async (path: string) => {
    for (const file of fake.files) if (file.startsWith(path)) fake.files.delete(file)
  },
}))

vi.mock(import("../lib/pinned-file.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  pathExists: async (path: string) => fake.files.has(path),
  ensurePinnedFile: async (path: string, url: string, hash: string) => {
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    fake.archives.push(url.split("/").at(-1)!)
    fake.files.add(path)
  },
}))

vi.mock("node:child_process", () => ({
  execFile: (
    command: string,
    args: string[],
    _options: object,
    callback: (error: Error | null, result?: { stdout: string }) => void,
  ) => {
    fake.commands.push([command, ...args.slice(4)].join(" "))
    if (command === "nvidia-smi")
      return fake.smi === null
        ? callback(new Error("not found"))
        : callback(null, { stdout: fake.smi })
    fake.files.add(join(args[3]!, "llama-server"))
    fake.files.add(join(args[3]!, "llama-server.exe"))
    callback(null)
  },
}))

const useMachine = (platform: string, arch: string) => {
  vi.stubEnv("PATH", "")
  vi.stubGlobal(
    "process",
    Object.create(process, { platform: { value: platform }, arch: { value: arch } }),
  )
}
const find = () => findLlamaServer("/models", new AbortController().signal)

beforeEach(() => {
  fake.files.clear()
  fake.archives = []
  fake.commands = []
  fake.smi = null
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it("installs the CUDA build and its libraries when the driver supports CUDA 13", async () => {
  useMachine("linux", "x64")
  fake.smi = "| NVIDIA-SMI 595.83  Driver Version: 596.71  CUDA Version: 13.2 |"
  const binary = await find()
  expect(binary).toBe(join("/models", "llama-b13559-cuda", "llama-server"))
  expect(fake.archives).toEqual([
    "llama-b13559-bin-ubuntu-cuda-13.5-x64.tar.gz",
    "cudart-llama-b13559-bin-ubuntu-cuda-13.5-x64.tar.gz",
  ])
  expect(fake.commands).toContain("tar --strip-components=1")

  fake.commands = []
  expect(await find()).toBe(binary)
  expect(fake.commands).toEqual([])
  expect(fake.archives).toHaveLength(2)
})

it.each([
  ["linux", "x64", "vulkan", "llama-b13559-bin-ubuntu-vulkan-x64.tar.gz"],
  ["linux", "arm64", "vulkan", "llama-b13559-bin-ubuntu-vulkan-arm64.tar.gz"],
  ["darwin", "arm64", "metal", "llama-b13559-bin-macos-arm64.tar.gz"],
  ["win32", "arm64", "cpu", "llama-b13559-bin-win-cpu-arm64.zip"],
])("installs the build for %s-%s without NVIDIA", async (platform, arch, flavor, archive) => {
  useMachine(platform, arch)
  fake.smi = platform === "linux" && arch === "x64" ? "CUDA Version: 12.8" : null
  expect(await find()).toContain(`llama-b13559-${flavor}`)
  expect(fake.archives).toEqual([archive])
})
