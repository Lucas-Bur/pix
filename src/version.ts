import { createRequire } from "node:module"

const require = createRequire(import.meta.url)

const manifest = require("../package.json") as {
  readonly version: string
  readonly engines: { readonly node: string }
}

/** Current pix package version. */
export const VERSION = manifest.version

/** Oldest Node.js version that pix supports. */
export const MINIMUM_NODE_VERSION = manifest.engines.node.replace(">=", "")
