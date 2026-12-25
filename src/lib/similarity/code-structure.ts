import type { LineRange } from "../../domain/query.js"
import { getExtension } from "../config/extension.js"

/** Consecutive tokens compared as one unit. Shorter ones occur in unrelated code. */
const RUN_LENGTH = 6

/** Words that belong to the syntax of a language. All other words are names, which do not count. */
const KEYWORDS = new Set(
  (
    "abstract as assert async await break case catch chan class const continue def default defer delete do " +
    "elif else enum except export extends final finally fn for foreach from fun func function go goto if impl " +
    "implements import in instanceof interface is lambda let loop match mod module namespace new not object of " +
    "operator or and override package private protected pub public raise record return select sizeof static struct " +
    "super switch template this self throw throws trait try type typedef typeof union unless until use using val var " +
    "virtual when where while with yield true false null nil none undefined"
  ).split(" "),
)

/** Imports and header guards look alike in every file, so they do not count. */
const PREAMBLE =
  /^(?:import\b(?!\s*\()[^;{\n]*(?:\{[^}]*\}[^;\n]*)?;?|from\s+\S+\s+import\s+(?:\([^)]*\)|[^\n]*)|(?:package|using|(?:pub\s+)?use)\s[^;\n{]*(?:\{[^;]*)?;?|#\s*(?:include|if|ifdef|ifndef|elif|else|endif|define|undef|pragma)\b[^\n]*)/u

const COMMENT_OR_TOKEN =
  /\/\*[\s\S]*?(?:\*\/|(?![\s\S]))|\/\/[^\n]*|"""[\s\S]*?(?:"""|(?![\s\S]))|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|[\p{L}_$][\p{L}\p{N}_$]*|\d[\w.]*|[^\s\w]|\n/u

/** Languages whose comments start with `#`. In others it has a meaning, for example in `this.#a`. */
const HASH_COMMENTS = new Set(
  ".py .pyi .rb .sh .bash .zsh .fish .ps1 .psm1 .r .pl .jl .ex .exs .cmake".split(" "),
)

const TOKENS = new RegExp(`${PREAMBLE.source}|${COMMENT_OR_TOKEN.source}`, "gmu")
const TOKENS_WITH_HASH_COMMENTS = new RegExp(
  `${PREAMBLE.source}|#[^\\n]*|${COMMENT_OR_TOKEN.source}`,
  "gmu",
)

/** File types with text or data instead of statements. */
const NOT_CODE = new Set(
  ".md .mdx .txt .adoc .rst .json .yaml .yml .toml .xml .properties .ini .cfg .conf .csv .lock lock .pdf".split(
    " ",
  ),
)

/** Whether the structure of a file says something about it. */
export const isCode = (file: string): boolean => !NOT_CODE.has(getExtension(file))

/** Structure of a source file without its names, values, comments, and formatting. */
export interface CodeStructure {
  /** Hash of each run of `RUN_LENGTH` tokens. */
  readonly runs: Int32Array
  /** 1-based line of each token. */
  readonly lines: Int32Array
}

const kindOf = (token: string): string | undefined => {
  const first = token[0]!
  // Comments, and preambles, which are the only other tokens with spaces.
  if (/^(?:\/[/*]|#.)|^\w+[\s{]/u.test(token)) return undefined
  if (token.length > 1 && /["'`]/u.test(first)) return "'"
  if (/\d/u.test(first)) return "0"
  if (!/[\p{L}_$]/u.test(first)) return token
  const word = token.toLowerCase()
  return KEYWORDS.has(word) ? word : "a"
}

const hashText = (text: string): number => {
  let hash = 7
  for (let index = 0; index < text.length; index++)
    hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0
  return hash
}

/** Read the structure of a source file. It needs no parser, so it exists for every language. */
export const codeStructure = (file: string, text: string): CodeStructure => {
  const tokens: number[] = []
  const lines: number[] = []
  let line = 1
  const pattern = HASH_COMMENTS.has(getExtension(file)) ? TOKENS_WITH_HASH_COMMENTS : TOKENS
  for (const [token] of text.matchAll(pattern)) {
    const kind = token === "\n" ? undefined : kindOf(token)
    if (kind !== undefined) {
      tokens.push(hashText(kind))
      lines.push(line)
    }
    for (let at = token.indexOf("\n"); at !== -1; at = token.indexOf("\n", at + 1)) line++
  }
  const runs = Int32Array.from(
    { length: Math.max(0, tokens.length - RUN_LENGTH + 1) },
    (_, start) => {
      let hash = 17
      for (let index = start; index < start + RUN_LENGTH; index++)
        hash = (Math.imul(hash, 1_000_003) ^ tokens[index]!) | 0
      return hash
    },
  )
  return { runs, lines: Int32Array.from(lines) }
}

/** Runs of a structure that lie completely within some lines. */
export const runsWithin = (
  { runs, lines }: CodeStructure,
  { startLine, endLine }: LineRange,
): Int32Array =>
  runs.filter((_, index) => lines[index]! >= startLine && lines[index + RUN_LENGTH - 1]! <= endLine)

/** Lines with a structure like the searched one. */
interface CopyMatch extends LineRange {
  /** Share of equal structure, from 0 to 1. Names and values do not count. */
  readonly score: number
}

/**
 * Searches files for the structure of one piece of code. Runs that occur in many files count less,
 * because they are typical for the language. `filesWithRun` is the number of files per run.
 */
export const createCopyFinder = (
  searched: Int32Array,
  filesWithRun: ReadonlyMap<number, number>,
  fileCount: number,
) => {
  const wanted = new Map<number, number>()
  const weights = new Map<number, number>()
  let total = 0
  for (const run of searched) {
    const weight = Math.log(1 + fileCount / Math.max(1, filesWithRun.get(run) ?? 1))
    wanted.set(run, (wanted.get(run) ?? 0) + 1)
    weights.set(run, weight)
    total += weight
  }
  const otherWeight = total / Math.max(1, searched.length)
  const weightOf = (run: number) => weights.get(run) ?? otherWeight

  /** Score of each window with the length of the searched code, by the index of its last run. */
  const scoreWindows = (runs: Int32Array): Float64Array => {
    const inWindow = new Map<number, number>()
    let shared = 0
    let all = 0
    return Float64Array.from(runs, (run, last) => {
      const count = (inWindow.get(run) ?? 0) + 1
      inWindow.set(run, count)
      all += weightOf(run)
      if (count <= (wanted.get(run) ?? 0)) shared += weightOf(run)
      const left = runs[last - searched.length]
      if (left !== undefined) {
        const before = inWindow.get(left)!
        inWindow.set(left, before - 1)
        all -= weightOf(left)
        if (before <= (wanted.get(left) ?? 0)) shared -= weightOf(left)
      }
      // Rounded, because sums in another order differ slightly for equal structures.
      return Math.round((2000 * shared) / (total + all)) / 1000
    })
  }

  /** Lines of a window from its first to its last run that the searched code has as well. */
  const linesOf = ({ runs, lines }: CodeStructure, last: number): LineRange => {
    let first = Math.max(0, last - searched.length + 1)
    let end = last
    while (first < end && !wanted.has(runs[first]!)) first++
    while (end > first && !wanted.has(runs[end]!)) end--
    return { startLine: lines[first]!, endLine: lines[end + RUN_LENGTH - 1]! }
  }

  /** Find all places of a file that reach `minScore` and do not overlap, best first. */
  return (
    structure: CodeStructure,
    minScore: number,
    isExcluded: (range: LineRange) => boolean,
  ): readonly CopyMatch[] => {
    const scores = scoreWindows(structure.runs)
    const candidates = [...scores.keys()]
      .filter((last) => scores[last]! >= minScore)
      .sort((left, right) => scores[right]! - scores[left]!)
    const found: CopyMatch[] = []
    for (const last of candidates) {
      const range = linesOf(structure, last)
      const overlaps = found.some(
        ({ startLine, endLine }) => startLine <= range.endLine && range.startLine <= endLine,
      )
      if (!overlaps && !isExcluded(range)) found.push({ ...range, score: scores[last]! })
    }
    return found
  }
}
