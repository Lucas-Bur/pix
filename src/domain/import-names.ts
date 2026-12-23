import { Schema } from "effect"

import type { Bm25Index } from "./ports.js"

/** One import statement or path as it appears in the source, before it is matched to a file. */
const ModuleImportSchema = Schema.Struct({
  /** Module as written: `./x.js`, `@scope/package/y`, `..config`, or `crate::display::Display`. */
  from: Schema.String,
  /** Names as the module exports them. */
  names: Schema.Array(Schema.String),
  /** Other names that the importing file gives them. */
  aliases: Schema.optionalKey(Schema.Array(Schema.String)),
})

/** One import statement or path as it appears in the source, before it is matched to a file. */
export type ModuleImport = typeof ModuleImportSchema.Type

/** What a file says about the modules of its project. */
export const FileModuleSchema = Schema.Struct({
  /** Name under which others import the directory of a `package.json`. */
  packageName: Schema.optionalKey(Schema.String),
  imports: Schema.Array(ModuleImportSchema),
})

/** What a file says about the modules of its project. */
export type FileModule = typeof FileModuleSchema.Type

/** BM25 statistics with one document per imported file: the names under which others import it. */
export interface ImportNameIndex {
  /** Paths of the imported files. `names` refers to their positions. */
  readonly files: readonly string[]
  readonly names: Bm25Index
}
