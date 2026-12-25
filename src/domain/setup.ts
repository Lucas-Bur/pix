import type { IndexMeta } from "./index-data.js"
import type { SparseContract } from "./sparse.js"

/**
 * Checks of `pix doctor` in the order of the report. Scripts read these names, so they must not
 * change.
 */
export type SetupCheckId =
  | "runtime"
  | "settings"
  | "aliases"
  | "project-directory"
  | "index"
  | "skipped-files"
  | "parsers"
  | "llama-server"
  | "dense-model"
  | "sparse-model"
  | "reranker"
  | "model-directory"
  | "embedding-cache"
  | "user-directories"
  | "local-connections"

/** Result of one check. */
export interface SetupCheck {
  readonly id: SetupCheckId
  /** `problem` means that searching fails. `warning` means that pix works, but not as it could. */
  readonly state: "ok" | "warning" | "problem"
  readonly message: string
  /** What the user can do about it. Every warning and every problem has one. */
  readonly next?: string
}

/** Node.js and the native modules that are part of the pix installation. */
export interface RuntimeInspection {
  readonly node: string
  readonly minimumNode: string
  /** Reason for every native module that does not load. */
  readonly failures: readonly string[]
}

/** `broken` parsers do not load, and `crashing` ones end the process that loads them. */
export type ParserState = "usable" | "missing" | "broken" | "crashing"

/** Whether the PDF parser reads a small PDF. It runs in a process of its own, so it cannot end pix. */
export type PdfParserInspection =
  | { readonly state: "usable" }
  | { readonly state: "missing" }
  | { readonly state: "broken"; readonly reason: string }

/** The llama-server that pix starts for its models. */
export interface LlamaServerInspection {
  readonly path: string
  /** Whether pix downloaded it. Otherwise it is on PATH. */
  readonly isPortable: boolean
  readonly version?: string
  /** Why it does not start. */
  readonly failure?: string
}

/** Files of a managed model. */
export interface ModelInspection {
  /** Whether pix still has to download a file. */
  readonly needsDownload: boolean
  /** Files with other content than pix expects. They stay until the user deletes them. */
  readonly damaged: readonly string[]
}

/** Index of the current project, read without updating it. */
export type IndexInspection =
  /** Another pix version wrote it with a different database layout. */
  | { readonly layout: "older" | "newer" }
  | {
      readonly layout: "current"
      readonly meta: IndexMeta
      readonly sparseContract: SparseContract
      /** Whether the index of a linked worktree misses the base with its other chunks. */
      readonly lacksBase: boolean
    }

/** Why pix cannot write a file or directory. */
export interface WriteFailure {
  /** `not-a-directory` means that a file is in the way. */
  readonly kind: "no-access" | "not-a-directory"
  readonly message: string
}

/** Directory for the data of all projects. */
export interface UserDirectoryInspection {
  readonly path: string
  readonly failure?: WriteFailure
}
