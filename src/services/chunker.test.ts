import crypto from "node:crypto"

import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"

import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import type { Chunk } from "../domain/chunk.js"
import type { IndexDiagnostic } from "../domain/diagnostics.js"
import { Chunker } from "../domain/ports.js"
import { joinPages } from "../lib/pdf-pages.js"
import { createTokenAwareChunking } from "../lib/token-count.js"
import { ChunkerLive } from "./chunker.js"
import { ConfigStoreLive } from "./config-store.js"

const testLayer = Layer.provideMerge(
  Layer.provideMerge(ChunkerLive, ConfigStoreLive),
  memoryFsLayer({}),
)

const wordCount = (text: string) => text.split(/\s+/u).filter(Boolean).length

const wordLimit = (maxTokens: number) => ({
  maxTokens,
  overlapLines: 0,
  countTokens: (text: string) => Effect.succeed(wordCount(text)),
  onDiagnostic: () => Effect.void,
})

/** Every character except whitespace is in exactly one chunk, and the lines are those of the text. */
const expectPartition = (source: string, chunks: readonly Chunk[]) => {
  const lines = source.split("\n")
  let end = 0
  for (const [idx, chunk] of chunks.entries()) {
    expect(chunk.idx).toBe(idx)
    expect(chunk.startOffset).toBeGreaterThanOrEqual(end)
    expect(source.slice(end, chunk.startOffset).trim()).toBe("")
    expect(source.slice(chunk.startOffset, chunk.endOffset)).toBe(chunk.text)
    const text = chunk.text.split("\n")
    expect(text[0]!.trim()).not.toBe("")
    expect(text.at(-1)!.trim()).not.toBe("")
    expect(lines[chunk.startLine - 1]).toContain(text[0])
    expect(lines[chunk.endLine - 1]).toContain(text.at(-1))
    expect(chunk.endLine - chunk.startLine).toBe(text.length - 1)
    end = chunk.endOffset
  }
  expect(source.slice(end).trim()).toBe("")
}

const SOURCES: Record<string, string> = {
  ts: `// License

import { a } from "a"

/** Doc. */
@decorate("x")
export class Store {
  size = 1 // trailing

  @log("y")
  load(input: string) {
    if (input) { return a(input, { deep: [1, 2] }) }

    return this.size
  }
}
;
function first() { return 1 } function second() { return 2 }

// The end.
`,
  jsx: `const View = ({ items }) => {
  const count = items.length

  return (
    <ul title="list">
      {items.map((item) => <li key={item.id}>{item.name} of {count}</li>)}
    </ul>
  )
}
`,
  py: `"""Module."""

import os

@app.get("/items")
def read(item: str, limit: int = 1):
    """Read items."""

    for part in item.split(","):
        print(part, limit)
    return os.path.join(item, "x")

# The end.
`,
  rs: `//! Crate.

#[derive(Debug)]
pub struct Point { x: i32, y: i32 }

impl Point {
    /// Doubles.
    #[inline]
    pub fn double(&self) -> Point {
        let x = self.x * 2;

        Point { x, y: self.y * 2 }
    }
}
`,
  java: `package a.b;

import java.util.List;

/** Doc. */
public class Store {
  private int size = 1;

  @Override
  public String load(String input) {
    if (input != null) { return input.trim(); }

    return List.of(input, "x").toString();
  }
}
`,
  kt: `package a.b

/** Doc. */
class Store(val size: Int) {
  fun load(input: String): String {
    if (input.isEmpty()) { return "empty" }

    return listOf(input, "x").joinToString(",")
  }
}

fun a() = 1
fun b() = 2
`,
  go: `package main

import "fmt"

// Load reads.
func Load(input string) (string, error) {
	if input == "" { return "", nil }

	fmt.Println(input, []int{1, 2})
	return input, nil
}

type Point struct { X int; Y int }
`,
  vue: `<!-- Doc. -->
<script lang="ts">
export default { name: "Store" }
</script>

<script setup lang="ts">
import { ref } from "vue"

const size = ref(1)
function load(input: string) {
  if (input) { return input.trim() }

  return size.value
}
</script>

<template>
  <ul title="list">
    <li v-for="item in items" :key="item.id">{{ item.name }}</li>
  </ul>
</template>

<style scoped>
ul { color: red }
</style>
`,
  svelte: `<script>
  let { count } = $props()
  const double = () => { return count * 2 }
</script>

{#if count > 1}
  <p class="many">{double()}</p>
{/if}

<style>
  p { color: red }
</style>
`,
}

const COVERAGE_CASES = Object.entries(SOURCES).flatMap(([extension, source]) => {
  const half = source.indexOf("\n", source.length / 2) + 1
  return [
    { name: extension, file: `src/a.${extension}`, source },
    {
      name: `${extension} with a syntax error`,
      file: `src/a.${extension}`,
      source: `${source.slice(0, half)}\\\n) = = (\n${source.slice(half)}`,
    },
  ]
})

it.effect.each([
  ...COVERAGE_CASES,
  {
    name: "kt with an error between functions",
    file: "src/a.kt",
    source: "fun a() = 1\n\\\nfun b() = 2\n",
  },
])("Chunker covers the whole file: $name", ({ file, source }) =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    for (const limit of [1, 2, 3, 5, 8, 13, 21, 1000]) {
      const chunks = yield* chunker.chunkText(source, file, wordLimit(limit))
      expectPartition(source, chunks)
      expect(chunks.every(({ text }) => wordCount(text) <= limit)).toBe(true)
    }
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker returns no chunks for empty and blank text", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    for (const file of ["src/empty.ts", "docs/empty.md"]) {
      expect(yield* chunker.chunkText("", file, wordLimit(5))).toEqual([])
      expect(yield* chunker.chunkText(" \n\n", file, wordLimit(5))).toEqual([])
    }
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker derives the chunk ID from the source range", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const [chunk] = yield* chunker.chunkText("\n  some text\n", "docs/a.md", wordLimit(5))
    const expectedId = crypto.createHash("sha1").update("docs/a.md:1:12").digest("hex").slice(0, 12)
    expect(chunk).toMatchObject({ id: expectedId, text: "  some text", startLine: 2, endLine: 2 })
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker packs whole declarations with the comments before them", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const small = "const first = 1\nconst second = 2"
    const documented = "/** Doubles a value. */\nfunction double(value) {\n  return value * 2\n}"
    const source = `${small}\n\n${documented}\n`

    const chunks = yield* chunker.chunkText(source, "src/a.ts", wordLimit(13))

    expect(chunks.map(({ text, startLine }) => [startLine, text])).toEqual([
      [1, small],
      [4, documented],
    ])
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker parses sources larger than one tree-sitter input slice", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const functions = Array.from(
      { length: 1_200 },
      (_, index) => `def function${index}():\n    return ${index}`,
    )

    const chunks = yield* chunker.chunkText(functions.join("\n"), "src/a.py", wordLimit(4))

    expect(chunks.map(({ text }) => text)).toEqual(functions)
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker reports a file without any structure and splits it along lines", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const diagnostics: IndexDiagnostic[] = []
    const source = "if (\n".repeat(70)

    const chunks = yield* chunker.chunkText(source, "src/malformed.ts", {
      ...wordLimit(20),
      onDiagnostic: (diagnostic) => Effect.sync(() => diagnostics.push(diagnostic)),
    })

    expectPartition(source, chunks)
    expect(chunks).toHaveLength(7)
    expect(diagnostics.map(({ kind }) => kind)).toEqual(["parser-fallback"])
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker cuts a component at its elements and functions", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const load = "function load(input) {\n  one(input)\n  two(input)\n}"
    const save = "function save(input) {\n  one(input)\n  two(input)\n}"
    const template = "<template>\n  <p>one two three four</p>\n</template>"
    const style = "<style>\n  p { color: red; margin: 0; top: 1px }\n</style>"
    const source = `<script setup>\n${load}\n\n${save}\n</script>\n\n${template}\n\n${style}\n`

    const chunksFor = (limit: number) => chunker.chunkText(source, "src/A.vue", wordLimit(limit))

    expect((yield* chunksFor(11)).map(({ text }) => text)).toEqual([
      `<script setup>\n${load}`,
      `${save}\n</script>`,
      template,
      style,
    ])
    expect((yield* chunksFor(100)).map(({ text }) => text)).toEqual([source.trim()])
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker covers a component whose first script is not closed", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const lines = Array.from({ length: 20 }, (_, index) => `  call${index}(input)`).join("\n")
    const source = `<script module>
function open(input) {
${lines}
</script>

<script>
function first(input) {
${lines}
}
function second(input) {
${lines}
}
</script>
`
    for (const limit of [3, 10, 30, 60]) {
      const chunks = yield* chunker.chunkText(source, "src/A.svelte", wordLimit(limit))
      expectPartition(source, chunks)
      expect(new Set(chunks.map(({ id }) => id)).size).toBe(chunks.length)
    }
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker keeps the callee and the closing delimiter of a split call", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const values = Array.from({ length: 20 }, (_, index) => `  const value${index} = ${index}`)
    const source = ['describe("suite", () => {', ...values, "})"].join("\n")

    const chunks = yield* chunker.chunkText(source, "src/call.ts", wordLimit(8))

    expectPartition(source, chunks)
    expect(chunks[0]!.text).toContain("value0")
    expect(chunks.at(-1)!.text).toContain("value19")
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

const SIGNATURE_CASES = [
  {
    file: "src/a.ts",
    open: "class Store {\n  small() { return 0 }\n",
    method: (name: string) => `  ${name}(input: string) {`,
    close: "  }",
    end: "}",
  },
  {
    file: "src/a.py",
    open: "class Store:\n    small = 0\n",
    method: (name: string) => `    @log("x")\n    def ${name}(self, input):`,
    close: "",
    end: "",
  },
  {
    file: "src/a.kt",
    open: "class Store {\n  val small = 0\n",
    method: (name: string) => `  fun ${name}(input: Int) {`,
    close: "  }",
    end: "}",
  },
]

it.effect.each(SIGNATURE_CASES)(
  "Chunker starts a chunk with the signature and body of a large method: $file",
  ({ file, open, method, close, end }) =>
    Effect.gen(function* () {
      const chunker = yield* Chunker
      const lines = (name: string) => [
        method(name),
        ...Array.from({ length: 12 }, (_, index) => `        ${name}${index}(input + ${index})`),
        close,
      ]
      const source = [open, ...lines("load"), ...lines("save"), end].join("\n")

      for (const limit of [12, 15, 20, 25, 30, 35]) {
        const chunks = yield* chunker.chunkText(source, file, wordLimit(limit))
        expectPartition(source, chunks)
        const save = chunks.find(({ text }) => text.includes(method("save")))
        expect(save?.text.startsWith(method("save"))).toBe(true)
        expect(save?.text).toContain("save0(")
        expect(chunks.find(({ text }) => text.includes(method("load")))?.text).toContain("load0(")
      }
    }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker keeps functions whole next to a syntax error", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const intact = "function intact() {\n  return 1\n}"
    const source = `const broken = = 1\n\n${intact}\n\nfunction other() {\n  return 2\n}\n`

    const chunks = yield* chunker.chunkText(source, "src/broken.ts", wordLimit(7))

    expect(chunks.map(({ text }) => text)).toContain(intact)
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker reports parserless files and skips only the word that is too long", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const diagnostics: IndexDiagnostic[] = []

    const chunks = yield* chunker.chunkText("ab abcdef cd", "docs/long-word.txt", {
      maxTokens: 3,
      overlapLines: 0,
      countTokens: (text) => Effect.succeed(text.length),
      onDiagnostic: (diagnostic) => Effect.sync(() => diagnostics.push(diagnostic)),
    })

    expect(chunks.map(({ text }) => text)).toEqual(["ab", "cd"])
    expect(diagnostics).toMatchObject([
      { kind: "parser-fallback" },
      { kind: "skipped-chunk", actualTokens: 6, limit: 3 },
    ])
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker fills line chunks and their overlap to the limit with few token counts", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const source = Array.from({ length: 1000 }, (_, index) => `line ${index}\n`).join("")
    let counts = 0

    const chunks = yield* chunker.chunkText(source, "docs/long.txt", {
      maxTokens: 200,
      overlapLines: 10,
      countTokens: (text) =>
        Effect.sync(() => {
          counts++
          return text.trim().split(/\s+/u).length
        }),
      onDiagnostic: () => Effect.void,
    })

    expect(chunks).toHaveLength(10)
    expect(chunks.map(({ startLine }) => startLine)).toEqual([
      1, 101, 201, 301, 401, 501, 601, 701, 801, 901,
    ])
    expect(counts).toBeLessThan(250)
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker does not repeat a chunk when only whitespace follows a skipped word", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const source = `kind: Blob\ndata: |\n  ${"ab".repeat(40)}\n\nnext: 1\n  ${"cd".repeat(40)}\n`

    const chunks = yield* chunker.chunkText(source, "k8s/blob.yaml", {
      maxTokens: 30,
      overlapLines: 5,
      countTokens: (text) => Effect.succeed(text.length),
      onDiagnostic: () => Effect.void,
    })

    expect(chunks.map(({ text }) => text)).toEqual(["kind: Blob\ndata: |", "next: 1"])
    expect(new Set(chunks.map(({ id }) => id)).size).toBe(chunks.length)
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker gives every overlapping line chunk text of its own", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const line = (index: number) => "word ".repeat(index % 9) + "x".repeat((index * 7) % 60)
    const source = Array.from({ length: 200 }, (_, index) => `${line(index)}\n`).join("")

    for (const maxTokens of [15, 40, 90]) {
      const chunks = yield* chunker.chunkText(source, "docs/a.txt", {
        maxTokens,
        overlapLines: 3,
        countTokens: (text) => Effect.succeed(text.length),
        onDiagnostic: () => Effect.void,
      })
      for (const [index, chunk] of chunks.entries()) {
        const previousEnd = chunks[index - 1]?.endOffset ?? 0
        expect(source.slice(previousEnd, chunk.endOffset).trim()).not.toBe("")
        expect(chunk.text.length).toBeLessThanOrEqual(maxTokens)
      }
    }
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker splits a long line without counting the rest of the file for every chunk", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const source = `[${Array.from({ length: 50_000 }, (_, index) => index).join(",")}]`
    let countedCharacters = 0
    const count = (text: string) =>
      Effect.sync(() => {
        countedCharacters += text.length
        return text.split(",").length
      })
    const embedder = {
      limits: { model: "test", maxInputTokens: 500 },
      countTokens: count,
    }

    const chunks = yield* chunker.chunkText(source, "docs/data.txt", {
      ...createTokenAwareChunking(undefined, embedder, embedder),
      overlapLines: 0,
      onDiagnostic: () => Effect.void,
    })

    expect(chunks.map(({ text }) => text).join("")).toBe(source)
    expect(chunks.every(({ text }) => text.split(",").length <= 500)).toBe(true)
    expect(countedCharacters).toBeLessThan(source.length * 50)
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker splits Markdown at headings and joins short sections", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const source = [
      "# Guide",
      "short intro",
      "## Install",
      "one two three",
      "```sh",
      "# a comment",
      "```",
      "## Use",
      "four five six",
      "seven eight nine",
    ].join("\n")

    const chunks = yield* chunker.chunkText(source, "docs/guide.md", wordLimit(13))
    expect(chunks.map(({ startLine, endLine }) => [startLine, endLine])).toEqual([
      [1, 2],
      [3, 7],
      [8, 10],
    ])

    const joined = yield* chunker.chunkText(source, "docs/guide.md", wordLimit(20))
    expect(joined.map(({ startLine }) => startLine)).toEqual([1, 8])
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker starts a chunk at a C function that has to be split", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const source = [
      "int limit = 3;",
      "",
      "static int run(int a) {",
      "  int first = a + 1;",
      "  int second = a + 2;",
      "  return first + second;",
      "}",
    ].join("\n")

    const chunks = yield* chunker.chunkText(source, "src/run.c", wordLimit(14))
    expect(chunks[0]?.text).toBe("int limit = 3;")
    expect(chunks[1]?.text).toMatch(/^static int run/u)
  }).pipe(Effect.provide(testLayer), Effect.scoped),
)

it.effect("Chunker splits each page of a PDF at its headings and never joins pages", () =>
  Effect.gen(function* () {
    const chunker = yield* Chunker
    const long = `# Setup\n${"one two three four\n".repeat(4)}# Usage\nfive six`
    const text = joinPages(["# Title", long, "", "last page"])
    const chunks = yield* chunker.chunkText(text, "manual.PDF", wordLimit(10))
    expectPartition(text.replaceAll("\f", " "), chunks)
    expect(chunks.map(({ page, text: chunk }) => [page, chunk.split("\n")[0]])).toEqual([
      [1, "# Title"],
      [2, "# Setup"],
      [2, "one two three four"],
      [2, "# Usage"],
      [4, "last page"],
    ])
  }).pipe(Effect.provide(testLayer)),
)
