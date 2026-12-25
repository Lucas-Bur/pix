import type { IdentifierKind } from "../domain/identifier.js"
import type { Grammar, ParserName } from "../domain/parsers.js"
import {
  identityProcessor,
  pdfProcessor,
  skipProcessor,
  type FileProcessor,
} from "./config/processors.js"
import { cMapKind, cppMapKind } from "./parsing/c.js"
import { goMapKind } from "./parsing/go.js"
import { javaMapKind } from "./parsing/java.js"
import { kotlinMapKind } from "./parsing/kotlin.js"
import { pythonMapKind } from "./parsing/python.js"
import { rustMapKind } from "./parsing/rust.js"
import { typescriptMapKind } from "./parsing/typescript.js"

/**
 * Per-extension behavior. Single source of truth for what we do with a file based on its extension:
 * read text via `processor`, and optionally parse its AST for chunking and identifier extraction
 * (null for extensions without a grammar, or that aren't worth parsing -- text, config, binary).
 */
export interface ExtensionEntry {
  /** Reads file content as text. Fails for unsupported/binary formats. */
  readonly processor: FileProcessor
  /** Grammar for chunking and identifier extraction, if installed. null = use line chunking. */
  readonly grammar: Grammar | null
  /** Parser without which `processor` cannot read the file at all. */
  readonly parser?: ParserName
  /** Grammar-specific declaration nodes used for identifier extraction. */
  readonly mapKind?: Record<string, IdentifierKind>
  /** Whether only the `<script>` elements of the file are code for the grammar. */
  readonly isComponent?: boolean
}

/**
 * Default mapping of file extension -> behavior. Used as the base for `buildExtensionRegistry` and
 * as the single place to add a new language (one entry per file extension, one grammar per
 * language).
 *
 * The user installs the parsers in `src/domain/parsers.ts` with `pix parser`. Other code extensions
 * carry null.
 */
const DEFAULT_EXTENSION_REGISTRY: Record<string, ExtensionEntry> = {
  // TypeScript-flavored. tree-sitter-typescript exposes two separate grammars:
  // `typescript` (strict TS, used for .ts and .js) and `tsx` (TS with JSX, for .tsx and .jsx).
  ".ts": { processor: identityProcessor, grammar: "typescript", mapKind: typescriptMapKind },
  ".mts": { processor: identityProcessor, grammar: "typescript", mapKind: typescriptMapKind },
  ".cts": { processor: identityProcessor, grammar: "typescript", mapKind: typescriptMapKind },
  ".tsx": { processor: identityProcessor, grammar: "tsx", mapKind: typescriptMapKind },
  ".js": { processor: identityProcessor, grammar: "typescript", mapKind: typescriptMapKind },
  ".mjs": { processor: identityProcessor, grammar: "typescript", mapKind: typescriptMapKind },
  ".cjs": { processor: identityProcessor, grammar: "typescript", mapKind: typescriptMapKind },
  ".jsx": { processor: identityProcessor, grammar: "tsx", mapKind: typescriptMapKind },
  ".py": { processor: identityProcessor, grammar: "python", mapKind: pythonMapKind },
  ".pyi": { processor: identityProcessor, grammar: "python", mapKind: pythonMapKind },
  ".rs": { processor: identityProcessor, grammar: "rust", mapKind: rustMapKind },
  ".java": { processor: identityProcessor, grammar: "java", mapKind: javaMapKind },
  ".kt": { processor: identityProcessor, grammar: "kotlin", mapKind: kotlinMapKind },
  ".kts": { processor: identityProcessor, grammar: "kotlin", mapKind: kotlinMapKind },
  ".go": { processor: identityProcessor, grammar: "go", mapKind: goMapKind },
  ".c": { processor: identityProcessor, grammar: "c", mapKind: cMapKind },
  ".cpp": { processor: identityProcessor, grammar: "cpp", mapKind: cppMapKind },
  ".h": { processor: identityProcessor, grammar: "cpp", mapKind: cppMapKind },
  ".hpp": { processor: identityProcessor, grammar: "cpp", mapKind: cppMapKind },
  ".cc": { processor: identityProcessor, grammar: "cpp", mapKind: cppMapKind },
  ".cxx": { processor: identityProcessor, grammar: "cpp", mapKind: cppMapKind },
  ".hh": { processor: identityProcessor, grammar: "cpp", mapKind: cppMapKind },
  ".cs": { processor: identityProcessor, grammar: null },
  // Other code -- grammar: null until pix offers a parser
  ".fs": { processor: identityProcessor, grammar: null },
  ".vb": { processor: identityProcessor, grammar: null },
  ".rb": { processor: identityProcessor, grammar: null },
  ".php": { processor: identityProcessor, grammar: null },
  ".swift": { processor: identityProcessor, grammar: null },
  ".scala": { processor: identityProcessor, grammar: null },
  ".groovy": { processor: identityProcessor, grammar: null },
  ".gradle": { processor: identityProcessor, grammar: null },
  ".dart": { processor: identityProcessor, grammar: null },
  ".lua": { processor: identityProcessor, grammar: null },
  ".pl": { processor: identityProcessor, grammar: null },
  ".r": { processor: identityProcessor, grammar: null },
  ".jl": { processor: identityProcessor, grammar: null },
  ".ex": { processor: identityProcessor, grammar: null },
  ".exs": { processor: identityProcessor, grammar: null },
  ".erl": { processor: identityProcessor, grammar: null },
  ".hs": { processor: identityProcessor, grammar: null },
  ".clj": { processor: identityProcessor, grammar: null },
  ".zig": { processor: identityProcessor, grammar: null },
  ".sol": { processor: identityProcessor, grammar: null },
  // Config / data -- no AST extraction
  ".json": { processor: identityProcessor, grammar: null },
  ".yaml": { processor: identityProcessor, grammar: null },
  ".yml": { processor: identityProcessor, grammar: null },
  ".toml": { processor: identityProcessor, grammar: null },
  ".xml": { processor: identityProcessor, grammar: null },
  ".properties": { processor: identityProcessor, grammar: null },
  ".ini": { processor: identityProcessor, grammar: null },
  ".cfg": { processor: identityProcessor, grammar: null },
  ".conf": { processor: identityProcessor, grammar: null },
  ".proto": { processor: identityProcessor, grammar: null },
  ".tf": { processor: identityProcessor, grammar: null },
  ".hcl": { processor: identityProcessor, grammar: null },
  ".csv": { processor: identityProcessor, grammar: null },
  // Docs
  ".md": { processor: identityProcessor, grammar: null },
  ".mdx": { processor: identityProcessor, grammar: null },
  ".txt": { processor: identityProcessor, grammar: null },
  ".adoc": { processor: identityProcessor, grammar: null },
  ".rst": { processor: identityProcessor, grammar: null },
  // Documents
  ".pdf": { processor: pdfProcessor, grammar: null, parser: "pdf" },
  // Web
  ".html": { processor: identityProcessor, grammar: null },
  ".vue": {
    processor: identityProcessor,
    grammar: "typescript",
    mapKind: typescriptMapKind,
    isComponent: true,
  },
  ".svelte": {
    processor: identityProcessor,
    grammar: "typescript",
    mapKind: typescriptMapKind,
    isComponent: true,
  },
  ".astro": { processor: identityProcessor, grammar: null },
  ".css": { processor: identityProcessor, grammar: null },
  ".scss": { processor: identityProcessor, grammar: null },
  ".sass": { processor: identityProcessor, grammar: null },
  ".less": { processor: identityProcessor, grammar: null },
  ".sql": { processor: identityProcessor, grammar: null },
  ".graphql": { processor: identityProcessor, grammar: null },
  // Shell / scripts
  ".sh": { processor: identityProcessor, grammar: null },
  ".bash": { processor: identityProcessor, grammar: null },
  ".zsh": { processor: identityProcessor, grammar: null },
  ".fish": { processor: identityProcessor, grammar: null },
  ".ps1": { processor: identityProcessor, grammar: null },
  ".psm1": { processor: identityProcessor, grammar: null },
  ".bat": { processor: identityProcessor, grammar: null },
  ".cmake": { processor: identityProcessor, grammar: null },
  ".dockerfile": { processor: identityProcessor, grammar: null },
  dockerfile: { processor: identityProcessor, grammar: null },
  // Config files (no leading dot)
  makefile: { processor: identityProcessor, grammar: null },
  gemfile: { processor: identityProcessor, grammar: null },
  // Lock files
  ".lock": { processor: identityProcessor, grammar: null },
  lock: { processor: identityProcessor, grammar: null },
}

/**
 * Builds a per-run registry by merging the default mapping with user-specified skip extensions.
 * Skip extensions override any existing entry -- both the processor becomes a skip-failure and the
 * grammar is cleared, so neither text extraction nor identifier extraction runs.
 */
export const buildExtensionRegistry = (
  skipExtensions: readonly string[],
): Record<string, ExtensionEntry> => {
  const registry: Record<string, ExtensionEntry> = { ...DEFAULT_EXTENSION_REGISTRY }
  for (const ext of skipExtensions) {
    registry[ext] = {
      processor: skipProcessor(ext),
      grammar: null,
    }
  }
  return registry
}
