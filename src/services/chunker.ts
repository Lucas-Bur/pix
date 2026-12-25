import { Data, Effect, Layer } from "effect"
import type Parser from "tree-sitter"

import type { Chunk } from "../domain/chunk.js"
import { DEFAULT_CONFIG } from "../domain/config.js"
import type { InferenceError, ModelLoadError, TokenLimitError } from "../domain/errors.js"
import { OversizedChunkError } from "../domain/errors.js"
import { parserOf, PARSERS, type Grammar } from "../domain/parsers.js"
import { ConfigStore, Chunker, type ChunkingOptions } from "../domain/ports.js"
import { chunkId } from "../lib/chunk-id.js"
import { getExtension } from "../lib/config/extension.js"
import { readComponent, type Component } from "../lib/parsing/component.js"
import { loadParser } from "../lib/parsing/load-parser.js"
import { markdownSectionStarts } from "../lib/parsing/markdown.js"
import { LEADING_NODE, parseTreeSitterSource } from "../lib/parsing/tree-sitter.js"
import { PAGE_BREAK } from "../lib/pdf-pages.js"
import { buildExtensionRegistry } from "../lib/registry.js"
import { ConfigStoreLive } from "./config-store.js"

// Intentionally local: this normalizes foreign tree-sitter throws and is fully eliminated by the
// line fallback below. Moving implementation-only errors into domain/errors.ts would expose a
// failure callers cannot observe or handle.
class AstChunkingError extends Data.TaggedError("AstChunkingError")<{
  readonly file: string
  readonly cause: unknown
}> {}

interface Range {
  readonly start: number
  readonly end: number
  /** Never join this range with the one before it. */
  readonly startsChunk?: boolean
}

type ChunkingError = ModelLoadError | InferenceError | TokenLimitError

const lineStartOffsets = (content: string): readonly number[] => {
  const offsets = [0]
  for (let index = 0; index < content.length; index++) {
    if (content[index] === "\n") offsets.push(index + 1)
  }
  return offsets
}

const lineIndexAtOffset = (offsets: readonly number[], offset: number): number => {
  let low = 0
  let high = offsets.length - 1
  let result = 0
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (offsets[middle]! <= offset) {
      result = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return result
}

/** The range without the blank lines before its text and the whitespace after it. */
const trimRange = (source: string, { start, end }: Range): Range => {
  const text = source.slice(start, end)
  return {
    start: start + (/^\s*\n/u.exec(text)?.[0].length ?? 0),
    end: start + text.trimEnd().length,
  }
}

const hasText = (source: string, { start, end }: Range): boolean =>
  /\S/u.test(source.slice(start, end))

/** Chunk for the trimmed range. */
const rangeChunk = (
  file: string,
  source: string,
  range: Range,
  lineStarts: readonly number[],
  idx: number,
): Chunk => {
  const { start: startOffset, end: endOffset } = trimRange(source, range)

  return {
    id: chunkId(file, `${startOffset}:${endOffset}`),
    idx,
    file,
    startLine: 1 + lineIndexAtOffset(lineStarts, startOffset),
    endLine: 1 + lineIndexAtOffset(lineStarts, endOffset),
    startOffset,
    endOffset,
    text: source.slice(startOffset, endOffset),
  }
}

/** File types that are split at `#` headings. */
const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx"])

/** Build the chunks of a file. Ranges without any text are left out. */
const rangeChunks = (
  file: string,
  source: string,
  ranges: readonly Range[],
  lineStarts: readonly number[],
): readonly Chunk[] =>
  ranges
    .filter((range) => hasText(source, range))
    .map((range, idx) => rangeChunk(file, source, range, lineStarts, idx))

const buildLineRanges = (content: string): readonly Range[] => {
  if (content.length === 0) return []
  const ranges: Range[] = []
  let start = 0
  for (let index = 0; index < content.length; index++) {
    if (content[index] !== "\n") continue
    ranges.push({ start, end: index + 1 })
    start = index + 1
  }
  if (start < content.length) ranges.push({ start, end: content.length })
  return ranges
}

/** Lines of the file that a range covers. */
const linesOf = (source: string, range: Range): readonly Range[] =>
  buildLineRanges(source.slice(range.start, range.end)).map((line) => ({
    start: range.start + line.start,
    end: range.start + line.end,
  }))

const SAFE_BOUNDARY = /[\s.,;:!?()[\]{}<>+\-*/=|&%]/u

/**
 * Largest number up to `limit` that fits, when `known` is already accepted. Takes growing steps and
 * then narrows down, so long runs need few token counts. Longer text never has fewer tokens.
 */
const largestFitting = <E>(
  known: number,
  limit: number,
  fits: (count: number) => Effect.Effect<boolean, E>,
): Effect.Effect<number, E> =>
  Effect.gen(function* () {
    let low = known
    let high = limit + 1
    for (let step = 1; low + 1 < high;) {
      const growing = low + step < high
      const next = growing ? low + step : Math.floor((low + high) / 2)
      if (yield* fits(next)) {
        low = next
        step = growing ? step * 2 : step
      } else {
        high = next
      }
    }
    return low
  })

/** Join neighbours while the joined text fits. A single item forms its own group in any case. */
const packGreedy = <T, E>(
  items: readonly T[],
  fits: (group: readonly T[]) => Effect.Effect<boolean, E>,
): Effect.Effect<readonly (readonly T[])[], E> =>
  Effect.gen(function* () {
    const groups: (readonly T[])[] = []
    for (let start = 0; start < items.length;) {
      const size = yield* largestFitting(1, items.length - start, (count) =>
        fits(items.slice(start, start + count)),
      )
      groups.push(items.slice(start, start + size))
      start += size
    }
    return groups
  })

/** Tokens of the text that a chunk for this range would store. */
const countRange = (source: string, range: Range, options: ChunkingOptions) => {
  const { start, end } = trimRange(source, range)
  return options.countTokens(source.slice(start, end))
}

/** End of the longest prefix that fits and ends at a safe boundary. */
const findLongestSafePrefix = (
  source: string,
  { start, end }: Range,
  options: ChunkingOptions,
): Effect.Effect<number | null, ChunkingError> =>
  Effect.gen(function* () {
    const fits = (length: number) =>
      Effect.map(
        countRange(source, { start, end: start + length }, options),
        (count) => count <= options.maxTokens,
      )
    const length = yield* largestFitting(0, end - start, fits)
    for (let boundary = start + length; boundary > start; boundary--) {
      if (SAFE_BOUNDARY.test(source[boundary - 1]!)) return boundary
    }
    return null
  })

const reportOversized = (
  file: string,
  source: string,
  range: Range,
  actualTokens: number,
  options: ChunkingOptions,
  lineStarts: readonly number[],
): Effect.Effect<void> => {
  const chunk = rangeChunk(file, source, range, lineStarts, 0)
  const error = new OversizedChunkError({
    message: `Cannot safely split ${file}:${chunk.startLine}-${chunk.endLine}; ${actualTokens} tokens exceed the limit of ${options.maxTokens}`,
    file,
    startLine: chunk.startLine,
    endLine: chunk.endLine,
    model: "dense+sparse",
    actualTokens,
    limit: options.maxTokens,
  })
  return options.onDiagnostic({
    kind: "skipped-chunk",
    file: error.file,
    startLine: error.startLine,
    endLine: error.endLine,
    model: error.model,
    actualTokens: error.actualTokens,
    limit: error.limit,
    message: error.message,
  })
}

const splitLongRange = (
  file: string,
  source: string,
  range: Range,
  options: ChunkingOptions,
  lineStarts: readonly number[],
): Effect.Effect<readonly Range[], ChunkingError> =>
  Effect.gen(function* () {
    const result: Range[] = []
    let start = range.start

    while (start < range.end) {
      const remaining: Range = { start, end: range.end }
      const remainingTokens = yield* countRange(source, remaining, options)
      if (remainingTokens <= options.maxTokens) {
        result.push(remaining)
        break
      }

      const next = yield* findLongestSafePrefix(source, remaining, options)
      if (next === null || next <= start) {
        const length = source.slice(start, range.end).search(SAFE_BOUNDARY)
        const word = { start, end: length < 0 ? range.end : start + length + 1 }
        const wordTokens = yield* countRange(source, word, options)
        yield* reportOversized(file, source, word, wordTokens, options, lineStarts)
        start = word.end
        continue
      }
      result.push({ start, end: next })
      start = next
    }

    return result
  })

/** Part of a node: one child together with the text between it and the previous part. */
interface NodePart {
  readonly node: Parser.SyntaxNode
  readonly range: Range
}

/** Body of a declaration or loop. The Kotlin grammar has no field for it. */
const bodyOf = (node: Parser.SyntaxNode): Parser.SyntaxNode | undefined =>
  node.childForFieldName("body") ?? node.namedChildren.find(({ type }) => type.endsWith("_body"))

/**
 * Cut a range between the children of its node that have a structure of their own. The first part
 * takes the text before its child and the last one the rest, so the parts always cover the range. A
 * cut goes to the end of the line unless the next child starts there.
 */
const partsOf = (
  { range }: NodePart,
  children: readonly Parser.SyntaxNode[],
  lineStarts: readonly number[],
): readonly NodePart[] => {
  const nodes = children.filter(
    ({ namedChildCount, type }) => namedChildCount > 0 && !LEADING_NODE.test(type),
  )
  let start = range.start
  return nodes.map((node, index) => {
    const next = nodes[index + 1]
    const nextLine = lineStarts[1 + lineIndexAtOffset(lineStarts, node.endIndex)] ?? range.end
    const end =
      next === undefined ? range.end : nextLine <= next.startIndex ? nextLine : node.endIndex
    const part = { node, range: { start, end } }
    start = end
    return part
  })
}

const joinRanges = (ranges: readonly Range[]): Range => ({
  start: ranges[0]!.start,
  end: ranges[ranges.length - 1]!.end,
})

const packRanges = (
  source: string,
  ranges: readonly Range[],
  options: ChunkingOptions,
): Effect.Effect<readonly Range[], ChunkingError> =>
  packGreedy(ranges, (group) =>
    group.every(
      (range, index) =>
        index === 0 || (!range.startsChunk && range.start === group[index - 1]!.end),
    )
      ? Effect.map(
          countRange(source, joinRanges(group), options),
          (count) => count <= options.maxTokens,
        )
      : Effect.succeed(false),
  ).pipe(Effect.map((groups) => groups.map(joinRanges)))

/** Join lines up to the token limit and split lines that exceed it on their own. */
const packLines = (
  file: string,
  source: string,
  lines: readonly Range[],
  options: ChunkingOptions,
  lineStarts: readonly number[],
): Effect.Effect<readonly Range[], ChunkingError> =>
  Effect.gen(function* () {
    const result: Range[] = []
    for (const range of yield* packRanges(source, lines, options)) {
      result.push(...(yield* splitLongRange(file, source, range, options, lineStarts)))
    }
    return result
  })

/**
 * Split a node along its children until every part fits, and along lines where it has none. The
 * caller joins small neighbours, but a declaration that is split starts a chunk of its own.
 */
const splitNode = (
  file: string,
  source: string,
  part: NodePart,
  options: ChunkingOptions,
  lineStarts: readonly number[],
): Effect.Effect<readonly Range[], ChunkingError> =>
  Effect.gen(function* () {
    const { node, range } = part
    if ((yield* countRange(source, range, options)) <= options.maxTokens) return [range]

    // Without a cut before the body, the name and the parameters stay with the first statements.
    const body = bodyOf(node)
    const signatureFits =
      body !== undefined &&
      (yield* countRange(source, { start: range.start, end: body.startIndex }, options)) <=
        options.maxTokens
    const parts = partsOf(part, signatureFits ? [body] : node.namedChildren, lineStarts)
    if (parts.length === 0) {
      return yield* packLines(file, source, linesOf(source, range), options, lineStarts)
    }

    const split = yield* Effect.forEach(parts, (child) =>
      splitNode(file, source, child, options, lineStarts),
    )
    const ranges = split.flat()
    return (node.childForFieldName("name") ?? node.childForFieldName("declarator")) === null
      ? ranges
      : ranges.map((child, index) => (index === 0 ? { ...child, startsChunk: true } : child))
  })

const applyLineOverlap = (
  source: string,
  ranges: readonly Range[],
  overlapLines: number,
  options: ChunkingOptions,
  lineStarts: readonly number[],
): Effect.Effect<readonly Range[], ChunkingError> =>
  Effect.gen(function* () {
    if (overlapLines <= 0 || ranges.length < 2) return ranges
    const result: Range[] = []

    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index]!
      if (index === 0) {
        result.push(range)
        continue
      }
      const startLine = lineStarts.findIndex((offset) => offset >= range.start)
      const overlap = yield* largestFitting(
        0,
        Math.min(overlapLines, Math.max(0, startLine)),
        (count) =>
          Effect.map(
            countRange(source, { start: lineStarts[startLine - count]!, end: range.end }, options),
            (tokens) => tokens <= options.maxTokens,
          ),
      )
      const candidate = overlap === 0 ? range.start : lineStarts[startLine - overlap]!
      result.push({ start: candidate, end: range.end })
    }
    return result
  })

const buildTokenLineChunks = (
  file: string,
  content: string,
  options: ChunkingOptions,
): Effect.Effect<readonly Chunk[], ChunkingError> =>
  Effect.gen(function* () {
    const lineStarts = lineStartOffsets(content)
    const ranges = yield* packLines(file, content, buildLineRanges(content), options, lineStarts)

    // Without text, a range would consist of its overlap and repeat the end of the previous chunk.
    const overlapped = yield* applyLineOverlap(
      content,
      ranges.filter((range) => hasText(content, range)),
      options.overlapLines,
      options,
      lineStarts,
    )
    return rangeChunks(file, content, overlapped, lineStarts)
  })

/**
 * Split a component that does not fit into one chunk. A part of it that has to be split starts a
 * chunk of its own.
 */
const splitComponent = (
  file: string,
  source: string,
  root: Parser.SyntaxNode,
  { sections }: Component,
  options: ChunkingOptions,
  lineStarts: readonly number[],
): Effect.Effect<readonly Range[], ChunkingError> =>
  Effect.gen(function* () {
    const whole = { start: 0, end: source.length }
    if ((yield* countRange(source, whole, options)) <= options.maxTokens) return [whole]
    const split = yield* Effect.forEach(sections, ({ start, end, isScript }) =>
      Effect.gen(function* () {
        const range = { start, end }
        if ((yield* countRange(source, range, options)) <= options.maxTokens) return [range]
        const statements = isScript
          ? root.namedChildren.filter(({ startIndex }) => start <= startIndex && startIndex < end)
          : []
        // With a syntax error, a statement can go on into the next script.
        const isClosed = statements.every(({ endIndex }) => endIndex <= end)
        const parts = isClosed ? partsOf({ node: root, range }, statements, lineStarts) : []
        const ranges =
          parts.length > 0
            ? (yield* Effect.forEach(parts, (part) =>
                splitNode(file, source, part, options, lineStarts),
              )).flat()
            : yield* packLines(file, source, linesOf(source, range), options, lineStarts)
        return ranges.map((child, index) => (index === 0 ? { ...child, startsChunk: true } : child))
      }),
    )
    return split.flat()
  })

const buildAstChunks = (
  grammar: Grammar,
  file: string,
  content: string,
  options: ChunkingOptions,
  component?: Component,
): Effect.Effect<readonly Chunk[], ChunkingError> =>
  Effect.gen(function* () {
    const tree = yield* Effect.try({
      try: () => {
        const parser = loadParser(grammar)
        return parser === null
          ? "not-installed"
          : parseTreeSitterSource(parser, component?.script ?? content)
      },
      catch: (cause) => new AstChunkingError({ file, cause }),
    }).pipe(
      Effect.catchTag("AstChunkingError", (error) =>
        options
          .onDiagnostic({
            kind: "parser-fallback",
            file,
            message: `AST parser failed; token-aware line fallback used (${String(error.cause)})`,
          })
          .pipe(Effect.as(null)),
      ),
    )

    if (tree === "not-installed") {
      const parser = parserOf(grammar)
      yield* options.onDiagnostic({
        kind: "parser-fallback",
        file,
        parser,
        message: `The parser for ${PARSERS[parser].label} is not installed or does not load; token-aware line fallback used`,
      })
      return yield* buildTokenLineChunks(file, content, options)
    }

    // Tree-sitter keeps the structure around a syntax error. Only without any structure it returns an
    // error as the root.
    if (tree === null || tree.rootNode.type === "ERROR") {
      if (tree !== null) {
        yield* options.onDiagnostic({
          kind: "parser-fallback",
          file,
          message: "AST contains syntax errors; token-aware line fallback used",
        })
      }
      return yield* buildTokenLineChunks(file, content, options)
    }

    const lineStarts = lineStartOffsets(content)
    const root = { node: tree.rootNode, range: { start: 0, end: content.length } }
    const parts = yield* component
      ? splitComponent(file, content, tree.rootNode, component, options, lineStarts)
      : splitNode(file, content, root, options, lineStarts)
    const ranges = yield* packRanges(content, parts, options)
    return rangeChunks(file, content, ranges, lineStarts)
  })

/** Join Markdown sections up to the token limit, and split longer ones along lines. */
const markdownRanges = (
  file: string,
  content: string,
  { start: offset, end: contentEnd }: Range,
  options: ChunkingOptions,
  lineStarts: readonly number[],
): Effect.Effect<readonly Range[], ChunkingError> =>
  Effect.gen(function* () {
    const starts = markdownSectionStarts(content.slice(offset, contentEnd))
    const sections = starts.map((start, index) => ({
      start: offset + start,
      end: offset + (starts[index + 1] ?? contentEnd - offset),
    }))
    const joined = yield* packRanges(content, sections, options)
    const ranges = yield* Effect.forEach(joined, (section) =>
      packLines(file, content, linesOf(content, section), options, lineStarts),
    )
    return ranges.flat()
  })

const buildMarkdownChunks = (
  file: string,
  content: string,
  options: ChunkingOptions,
): Effect.Effect<readonly Chunk[], ChunkingError> => {
  const lineStarts = lineStartOffsets(content)
  return Effect.map(
    markdownRanges(file, content, { start: 0, end: content.length }, options, lineStarts),
    (ranges) => rangeChunks(file, content, ranges, lineStarts),
  )
}

/** Split each page of a PDF like Markdown. A chunk never covers two pages. */
const buildPdfChunks = (
  file: string,
  content: string,
  options: ChunkingOptions,
): Effect.Effect<readonly Chunk[], ChunkingError> =>
  Effect.gen(function* () {
    const lineStarts = lineStartOffsets(content)
    const chunks: Chunk[] = []
    let start = 0
    for (const [index, text] of content.split(PAGE_BREAK).entries()) {
      const range = { start, end: start + text.length }
      const ranges = yield* markdownRanges(file, content, range, options, lineStarts)
      for (const chunk of rangeChunks(file, content, ranges, lineStarts)) {
        chunks.push({ ...chunk, idx: chunks.length, page: index + 1 })
      }
      start = range.end + PAGE_BREAK.length
    }
    return chunks
  })

const buildParserlessChunks = (
  file: string,
  content: string,
  options: ChunkingOptions,
): Effect.Effect<readonly Chunk[], ChunkingError> =>
  Effect.gen(function* () {
    yield* options.onDiagnostic({
      kind: "parser-fallback",
      file,
      message: "No AST parser is registered; token-aware line fallback used",
    })
    return yield* buildTokenLineChunks(file, content, options)
  })

const make = Effect.gen(function* () {
  const configStore = yield* ConfigStore

  const config = yield* configStore.readConfig.pipe(Effect.orElseSucceed(() => DEFAULT_CONFIG))
  const registry = buildExtensionRegistry(config.skipExtensions)

  const chunkText = (
    text: string,
    file: string,
    options: ChunkingOptions,
  ): Effect.Effect<readonly Chunk[], ChunkingError> =>
    chunkTextWithRegistry(text, file, registry, options)

  return { chunkText } as const
})

/** Chunk source text using an explicit extension registry without reading project state. */
export const chunkTextWithRegistry = (
  text: string,
  file: string,
  registry: ReturnType<typeof buildExtensionRegistry>,
  options: ChunkingOptions,
): Effect.Effect<readonly Chunk[], ChunkingError> => {
  if (text === "") return Effect.succeed([])

  const extension = getExtension(file)
  if (MARKDOWN_EXTENSIONS.has(extension)) return buildMarkdownChunks(file, text, options)
  if (extension === ".pdf") return buildPdfChunks(file, text, options)
  const entry = registry[extension]
  if (!entry?.grammar) return buildParserlessChunks(file, text, options)

  const component = entry.isComponent ? readComponent(text) : undefined
  return buildAstChunks(entry.grammar, file, text, options, component)
}

export const ChunkerBase = Layer.effect(Chunker, make)

export const ChunkerLive = Layer.provideMerge(ChunkerBase, ConfigStoreLive)
