import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { access, mkdir, rename, rm } from "node:fs/promises"
import { delimiter, join, resolve } from "node:path"
import { promisify } from "node:util"

import { ensurePinnedFile, pathExists } from "../lib/pinned-file.js"

const run = promisify(execFile)
const RELEASE = "b13559"

/** Release archives that form one portable build when extracted into the same directory. */
type Build = readonly { readonly file: string; readonly hash: string }[]

/** Official llama.cpp builds by `platform-arch`. Every build falls back to the CPU on its own. */
const builds: Readonly<Record<string, Readonly<Record<string, Build>>>> = {
  "win32-x64": {
    vulkan: [
      {
        file: `llama-${RELEASE}-bin-win-vulkan-x64.zip`,
        hash: "4d21c498e36e6ae685ad5a42deffb3b1824957e4fce7b522069fa341ee137031",
      },
    ],
    cpu: [
      {
        file: `llama-${RELEASE}-bin-win-cpu-x64.zip`,
        hash: "12006875947be52fd210d0b764162e86838ad7624d6e837f9978f5da8a8c8344",
      },
    ],
  },
  "win32-arm64": {
    vulkan: [
      {
        file: `llama-${RELEASE}-bin-win-vulkan-arm64.zip`,
        hash: "413994b3eb450b4db89fc56f01a6074bb28d733e9cdbe5e39a9d05991b804a2e",
      },
    ],
    cpu: [
      {
        file: `llama-${RELEASE}-bin-win-cpu-arm64.zip`,
        hash: "f70430b18f0005572e36eca161ea98446b8ec534d576eba19bdd8195831c28cd",
      },
    ],
  },
  "darwin-arm64": {
    metal: [
      {
        file: `llama-${RELEASE}-bin-macos-arm64.tar.gz`,
        hash: "59fdff6b7407771bbeb3cfe7122fcb908193905ff8b2046467a87391c9f19d44",
      },
    ],
  },
  "linux-x64": {
    // The second archive carries the CUDA libraries, so only the NVIDIA driver has to be installed.
    cuda: [
      {
        file: `llama-${RELEASE}-bin-ubuntu-cuda-13.5-x64.tar.gz`,
        hash: "e2a8c1eb94da0d9e715480717dec8d25f260277fc208c43efccbf9172a257cfb",
      },
      {
        file: `cudart-llama-${RELEASE}-bin-ubuntu-cuda-13.5-x64.tar.gz`,
        hash: "0b9c688e510bfe5f529832dbcb41e0dcbbc28e0a502ee96c66a50f4f450f726f",
      },
    ],
    vulkan: [
      {
        file: `llama-${RELEASE}-bin-ubuntu-vulkan-x64.tar.gz`,
        hash: "54c47b58beee834979eab8ea12c7aa6a79c899b93dce2e9dc19c5991dd9c5a6f",
      },
    ],
  },
  "linux-arm64": {
    cuda: [
      {
        file: `llama-${RELEASE}-bin-ubuntu-cuda-13.5-arm64.tar.gz`,
        hash: "e6bf42853c2cde00bd61173fbf0f0161eee200f0b1d9970c8fa6bb529af5f62c",
      },
      {
        file: `cudart-llama-${RELEASE}-bin-ubuntu-cuda-13.5-arm64.tar.gz`,
        hash: "d14bf6cc2bca8feb8ab03ba12963fbdd9b4bc179cdfe149a7ff0dd85eccc5f6a",
      },
    ],
    vulkan: [
      {
        file: `llama-${RELEASE}-bin-ubuntu-vulkan-arm64.tar.gz`,
        hash: "d00a8a2e973d733b40f2b4e2ba34c97f7bd3474ec2e0ba822d226b2f6d6c0a16",
      },
    ],
  },
}

/** CUDA 13 builds run on every driver that reports CUDA 13 or newer. */
const supportsCuda13 = (signal: AbortSignal) =>
  run("nvidia-smi", [], { signal }).then(
    ({ stdout }) => Number(/CUDA Version: *(\d+)/.exec(stdout)?.[1] ?? 0) >= 13,
    () => false,
  )

const preferredFlavor = async (signal: AbortSignal) => {
  if (process.platform === "darwin") return "metal"
  if (process.platform === "linux") return (await supportsCuda13(signal)) ? "cuda" : "vulkan"
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32")
  return (await pathExists(join(system, "vulkan-1.dll"))) ? "vulkan" : "cpu"
}

const executableName = () => (process.platform === "win32" ? "llama-server.exe" : "llama-server")

const install = async (directory: string, build: Build, signal: AbortSignal) => {
  const executable = executableName()
  const temporary = `${directory}.${randomUUID()}.part`
  await mkdir(temporary)
  try {
    for (const { file, hash } of build) {
      const archive = join(temporary, file)
      const url = `https://github.com/ggml-org/llama.cpp/releases/download/${RELEASE}/${file}`
      await ensurePinnedFile(archive, url, hash, signal)
      // Only the tar archives wrap their files in a directory. Windows ships a tar that reads zip.
      const strip = file.endsWith(".zip") ? [] : ["--strip-components=1"]
      const tar = process.platform === "win32" ? "tar.exe" : "tar"
      await run(tar, ["-xf", archive, "-C", temporary, ...strip], { windowsHide: true, signal })
      await rm(archive, { force: true })
    }
    await access(join(temporary, executable))
    // Another pix process may have finished the same installation first.
    await rename(temporary, directory).catch(async (error: unknown) => {
      if (!(await pathExists(directory))) throw error
    })
  } finally {
    await rm(temporary, { force: true, recursive: true })
  }
}

const unsupportedPlatform = (platform: string) => {
  const intelMac = platform === "darwin-x64"
  return new Error(
    `pix cannot install llama-server on ${intelMac ? "Intel Macs" : platform}, because llama.cpp publishes no build for ${intelMac ? "them" : "it"}. Install llama.cpp yourself${intelMac ? " (brew install llama.cpp)" : ""} so that llama-server is on PATH.`,
  )
}

/** Find llama-server on PATH, or install the pinned portable build for this machine once. */
export const findLlamaServer = async (root: string, signal: AbortSignal): Promise<string> => {
  const executable = executableName()
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue
    const path = resolve(dir, executable)
    if (await pathExists(path)) return path
  }
  const platform = `${process.platform}-${process.arch}`
  const flavors = builds[platform]
  if (!flavors) throw unsupportedPlatform(platform)
  const directoryOf = (flavor: string) => join(root, `llama-${RELEASE}-${flavor}`)
  for (const flavor of Object.keys(flavors)) {
    const installed = join(directoryOf(flavor), executable)
    if (await pathExists(installed)) return installed
  }
  const flavor = await preferredFlavor(signal)
  const directory = directoryOf(flavor)
  await install(directory, flavors[flavor] ?? [], signal)
  return join(directory, executable)
}
