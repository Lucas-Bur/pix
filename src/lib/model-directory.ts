import { homedir } from "node:os"
import { posix, win32 } from "node:path"

/** Process environment that decides where models are stored. */
export interface ModelDirectoryOptions {
  readonly platform?: NodeJS.Platform
  readonly home?: string
  readonly env?: Readonly<Record<string, string | undefined>>
}

/**
 * Per-user directory for model weights, tokenizers, and the portable llama.cpp build. All projects
 * share it. It stays outside of the projects because one set of models takes several hundred
 * megabytes, and because ONNX Runtime cannot load models that OneDrive keeps as reparse points.
 */
export const modelDirectory = ({
  platform = process.platform,
  home = homedir(),
  env = process.env,
}: ModelDirectoryOptions = {}): string => {
  if (env.PIX_MODEL_DIR) return env.PIX_MODEL_DIR
  return platform === "win32"
    ? win32.join(env.LOCALAPPDATA || win32.join(home, "AppData", "Local"), "pix", "models")
    : posix.join(env.XDG_CACHE_HOME || posix.join(home, ".cache"), "pix", "models")
}
