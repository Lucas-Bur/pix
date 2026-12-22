import { homedir } from "node:os"
import { posix, win32 } from "node:path"

/** Process environment that decides where shared files are stored. */
export interface CacheLocationOptions {
  readonly platform?: NodeJS.Platform
  readonly home?: string
  readonly env?: Readonly<Record<string, string | undefined>>
}

const userCachePath = (
  name: string,
  { platform = process.platform, home = homedir(), env = process.env }: CacheLocationOptions,
): string =>
  platform === "win32"
    ? win32.join(env.LOCALAPPDATA || win32.join(home, "AppData", "Local"), "pix", name)
    : posix.join(env.XDG_CACHE_HOME || posix.join(home, ".cache"), "pix", name)

/**
 * Per-user directory for model weights, tokenizers, and the portable llama.cpp build. All projects
 * share it. It stays outside of the projects because one set of models takes several hundred
 * megabytes, and because ONNX Runtime cannot load models that OneDrive keeps as reparse points.
 */
export const modelDirectory = (options: CacheLocationOptions = {}): string =>
  (options.env ?? process.env).PIX_MODEL_DIR || userCachePath("models", options)

/**
 * Per-user SQLite file with the embeddings of all projects, or `null` when
 * `PIX_EMBEDDING_CACHE=off`. The number in the name is the format version, so pix versions with
 * different formats never open the same file.
 */
export const embeddingCacheFile = (options: CacheLocationOptions = {}): string | null => {
  const configured = (options.env ?? process.env).PIX_EMBEDDING_CACHE
  if (configured === "off") return null
  return configured || userCachePath("embeddings-1.db", options)
}

/** Per-user directory with one small file for each indexed project. */
export const projectRegistryDirectory = (options: CacheLocationOptions = {}): string =>
  userCachePath("projects", options)
