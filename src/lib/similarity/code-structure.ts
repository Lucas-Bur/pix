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

/** How a language writes comments. All others write them like C. */
const HASH = /#[^\n]*/u.source
const DASHES = /--[^\n]*/u.source
const MARKUP = /<!--/u.source
/** Not in a path such as `scope/*`, a URL, or a regular expression such as `/\/\//`. */
const SLASHES = /(?<![\w/\\])\/\*|(?<![:\\])\/\/[^\n]*/u.source

const COMMENTS = new Map(
  Object.entries({
    [HASH]:
      ".py .pyi .rb .sh .bash .zsh .fish .ps1 .psm1 .r .pl .jl .ex .exs .cmake .dockerfile dockerfile makefile gemfile",
    [DASHES]: ".lua .hs",
    [`${DASHES}|${SLASHES}`]: ".sql",
    [`${MARKUP}|${SLASHES}`]: ".vue .svelte .astro .html",
    // `#[` starts an attribute.
    [`#(?!\\[)[^\\n]*|${SLASHES}`]: ".php",
  }).flatMap(([comment, extensions]) =>
    extensions.split(" ").map((extension) => [extension, comment] as const),
  ),
)

/** Longest list of names in one import that is recognized. Limits the time for a list without end. */
const NAMES = "{0,5000}"

/** Imports and header guards look alike in every file, so they do not count. */
const PREAMBLE = [
  // TypeScript, Java, Kotlin, Python: `import { a } from "b"`, `import a.b`, `from a import (b)`
  `import\\b(?!\\s*\\()[^;{\\n]*(?:\\{[^}]${NAMES}\\}[^;\\n]*)?;?`,
  `from[ \\t]+\\S+[ \\t]+import[ \\t]+(?:\\([^)]${NAMES}\\)|[^\\n]*)`,
  // Go
  `import[ \\t]*\\((?:\\s*(?:[\\w.]+[ \\t]+)?"[^"\\n]*"[^\\n]*)${NAMES}\\s*\\)`,
  "package[ \\t]+[\\w.]+;?",
  // Rust, PHP, C#, C++
  `(?:pub[ \\t]+)?use[ \\t]+[\\w:\\\\]+(?:\\{[^;]${NAMES})?[^;\\n]*;`,
  "using[ \\t]+[\\w.:= \\t]+;",
  "#[ \\t]*(?:include|if|ifdef|ifndef|elif|else|endif|define|undef|pragma)\\b[^\\n]*",
].join("|")

const TOKEN =
  /"""|'''|`|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n]){0,1000}'|[\p{L}_$][\p{L}\p{N}_$]*|\d[\w.]*|[^\s\w]|\n/u
    .source

/** Tokens of a language. The first group holds what does not count. */
const patternOf = (comment: string) => new RegExp(`(^(?:${PREAMBLE})|${comment})|${TOKEN}`, "gmu")

const DEFAULT_PATTERN = patternOf(SLASHES)
const PATTERNS = new Map(
  [...COMMENTS].map(([extension, comment]) => [extension, patternOf(comment)] as const),
)

/** Ends of tokens that can have any length. */
const ENDS = new Map([
  ["/*", /\*\//gu],
  ["<!--", /-->/gu],
  ['"""', /"""/gu],
  ["'''", /'''/gu],
  ["`", /(?<!\\)(?:\\\\)*`/gu],
])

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
  /** 1-based first line of each run. */
  readonly startLines: Int32Array
  /** 1-based last line of each run. */
  readonly endLines: Int32Array
}

const kindOf = (token: string): string => {
  const first = token[0]!
  if (/["'`]/u.test(first)) return token.length > 1 ? "'" : token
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

/** Token with the offset of its end. `counts` is false for comments and imports. */
interface Token {
  readonly text: string
  readonly end: number
  readonly counts: boolean
}

/** Split a file into tokens. Reads every part once, also when a string or comment never ends. */
function* tokensOf(file: string, text: string): Generator<Token> {
  const pattern = new RegExp(PATTERNS.get(getExtension(file)) ?? DEFAULT_PATTERN)
  const withoutEnd = new Set<string>()
  for (let match; (match = pattern.exec(text)) !== null;) {
    const counts = match[1] === undefined
    const opening = match[0]
    const closing = withoutEnd.has(opening) ? undefined : ENDS.get(opening)
    if (closing) {
      closing.lastIndex = pattern.lastIndex
      if (closing.test(text)) pattern.lastIndex = closing.lastIndex
      else if (counts) withoutEnd.add(opening)
      else pattern.lastIndex = text.length
    }
    yield { text: text.slice(match.index, pattern.lastIndex), end: pattern.lastIndex, counts }
    if (pattern.lastIndex === text.length) return
  }
}

const countLines = (text: string): number => {
  let count = 0
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) count++
  return count
}

/** Read the structure of a source file. It needs no parser, so it exists for every language. */
export const codeStructure = (file: string, text: string): CodeStructure => {
  const tokens: number[] = []
  const startLines: number[] = []
  const endLines: number[] = []
  let line = 1
  for (const token of tokensOf(file, text)) {
    const startLine = line
    line += countLines(token.text)
    if (!token.counts || token.text === "\n") continue
    tokens.push(hashText(kindOf(token.text)))
    startLines.push(startLine)
    endLines.push(line)
  }
  const count = Math.max(0, tokens.length - RUN_LENGTH + 1)
  const runs = Int32Array.from({ length: count }, (_, start) => {
    let hash = 17
    for (let index = start; index < start + RUN_LENGTH; index++)
      hash = (Math.imul(hash, 1_000_003) ^ tokens[index]!) | 0
    return hash
  })
  return {
    runs,
    startLines: Int32Array.from(startLines.slice(0, count)),
    endLines: Int32Array.from(endLines.slice(RUN_LENGTH - 1)),
  }
}

/** Runs of a structure that lie completely within some lines. */
export const runsWithin = (
  { runs, startLines, endLines }: CodeStructure,
  { startLine, endLine }: LineRange,
): Int32Array =>
  runs.filter((_, index) => startLines[index]! >= startLine && endLines[index]! <= endLine)

/** Lines with a structure like the searched one. */
interface CopyMatch extends LineRange {
  /** Share of equal structure, from 0 to 1. Names and values do not count. */
  readonly score: number
}

/** Number of sorted ranges that start at or before a line. */
const positionAfter = (sorted: readonly LineRange[], line: number): number => {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (sorted[middle]!.startLine <= line) low = middle + 1
    else high = middle
  }
  return low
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
  const linesOf = ({ runs, startLines, endLines }: CodeStructure, last: number): LineRange => {
    let first = Math.max(0, last - searched.length + 1)
    let end = last
    while (first < end && !wanted.has(runs[first]!)) first++
    while (end > first && !wanted.has(runs[end]!)) end--
    return { startLine: startLines[first]!, endLine: endLines[end]! }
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
    /** Found ranges by their first line. They do not overlap. */
    const sorted: LineRange[] = []
    for (const last of candidates) {
      const range = linesOf(structure, last)
      const next = positionAfter(sorted, range.endLine)
      if ((sorted[next - 1]?.endLine ?? 0) >= range.startLine || isExcluded(range)) continue
      sorted.splice(next, 0, range)
      found.push({ ...range, score: scores[last]! })
    }
    return found
  }
}
