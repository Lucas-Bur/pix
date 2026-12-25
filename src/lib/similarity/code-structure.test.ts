import { expect, it } from "@effect/vitest"

import type { LineRange } from "../../domain/query.js"
import { codeStructure, createCopyFinder, isCode, runsWithin } from "./code-structure.js"

const structure = (text: string, file = "a.ts") => [...codeStructure(file, text).runs]

const LOAD = `function load(input: string, limit = 10) {
  // Reads all parts.
  for (const part of input.split(",")) {
    if (part.length > limit) return null
    save(part, "done")
  }
  return input
}`

const RENAMED = `function fetchAll(text: string, max = 99) {
  for (const item of text.split(";")) { if (item.size > max) return null
    store(item, 'x y') }
  /* Nothing left. */
  return text
}`

/** Places of `files` that are like the lines of the first one. */
const copiesOf = (files: readonly string[], range: LineRange, minScore = 0.6) => {
  const structures = files.map((text) => codeStructure("a.ts", text))
  const searched = runsWithin(structures[0]!, range)
  const counts = new Map<number, number>()
  for (const { runs } of structures)
    for (const run of new Set(runs)) counts.set(run, (counts.get(run) ?? 0) + 1)
  const find = createCopyFinder(searched, counts, files.length)
  return structures.map((entry, index) =>
    find(
      entry,
      minScore,
      ({ startLine, endLine }) =>
        index === 0 && startLine <= range.endLine && range.startLine <= endLine,
    ),
  )
}

it("ignores names, values, comments, and formatting", () => {
  expect(structure(LOAD)).toEqual(structure(RENAMED))
  expect(structure(LOAD)).not.toEqual(structure(LOAD.replace("return null", "continue")))
})

it.each([
  ["a.ts", 'import { a,\n  b } from "x"\nimport c from "y"\n'],
  ["a.py", "from a.b import (\n  c,\n  d,\n)\nimport e\n# note\n"],
  ["a.kt", "package a.b\n\nimport a.b.C\nimport d.e.F\n"],
  ["a.java", "package a.b;\nimport java.util.List;\n"],
  ["a.rs", "use std::{\n  fs,\n  io,\n};\npub use a::b;\n"],
  ["a.go", 'package a\n\nimport (\n\t"fmt"\n\tb "x/y" // note\n\n\t"z"\n)\nimport "q"\n'],
  ["a.cs", "using System;\nusing A = B.C;\n"],
  ["a.h", '#ifndef A_H_\n#define A_H_\n#include <b>\n#include "c.h"\n'],
])("ignores the imports and guards at the start of %s", (file, preamble) => {
  const code = "a = b(c, d)\ne = f(g, h)\n"
  expect(structure(preamble + code, file)).toEqual(structure(code, file))
})

it("keeps private members and a dynamic import", () => {
  expect(structure("this.#a = await import(b)\nc()")).not.toEqual(structure("this.\nc()"))
  expect(structure("import(a).then((b) => b.c())").length).toBeGreaterThan(0)
})

it.each([
  ["a.sh", 'rm -rf build/*\ncp "$a"/* b # all /*\n', 'rm -rf dist/*\ncp "$c"/* d\n'],
  ["a.py", "a = b // 2 + c(d)\n#\nif e(f):\n", "g = h // 7 + i(j) # half\nif k(l):\n"],
  [
    "a.tsx",
    "<code>@a/*</code>\n<a>https://b.c</a>\n",
    "<code>@b/*</code> // c\n<a>https://d.e</a>\n",
  ],
  [
    "a.ts",
    "a.replace(/\\/*$/, b)\nc(/^d?:\\/\\//.test(e))\n",
    "f.replace(/\\/*$/, g) /* h */\ni(/^j?:\\/\\//.test(k))\n",
  ],
  ["a.sql", "select a from b -- c\nwhere d = 1", "select e /* f */ from g\nwhere h = 2"],
  ["a.vue", "<!-- a /* -->\n<p>{{ b }}</p>", "<p>{{ c }}</p>"],
  ["a.php", "#[A]\n$b = c($d); # e", "#[F]\n$g = h($i); // j"],
  ["a.py", "def a():\n  '''It's\n  b\n  '''\n  return c", 'def d():\n  """Text"""\n  return e'],
])("reads the comments of %s", (file, left, right) => {
  expect(structure(left, file)).toEqual(structure(right, file))
  expect(structure(`${left}\nx(y, z)`, file).length).toBeGreaterThan(structure(left, file).length)
})

it("knows that a multiline string ends on a later line", () => {
  const text = "const a = b(c, d)\nconst e = f(`g\nh\ni`)\n"
  expect(codeStructure("a.ts", text).endLines.at(-1)).toBe(4)
  const inner = runsWithin(codeStructure("a.ts", text), { startLine: 1, endLine: 2 })
  expect(inner.length).toBeLessThan(codeStructure("a.ts", text).runs.length)
})

it("does not take a package block for an import", () => {
  expect(structure("package a {\n  b(c, d)\n}", "a.scala").length).toBeGreaterThan(0)
})

it.each([
  ["import {\n", 40_000],
  ["from a import (b\n", 30_000],
  ['\\"', 200_000],
  ["\\`", 200_000],
  ["/* ", 200_000],
  ["{ a: 1, b: 2 },\n", 40_000],
])("reads many %j in a short time", (part, count) => {
  const text = part.repeat(count)
  const start = performance.now()
  const entry = codeStructure("a.ts", text)
  const searched = entry.runs.slice(0, 40)
  createCopyFinder(searched, new Map(), 1)(entry, 0.6, () => false)
  expect(performance.now() - start).toBeLessThan(4_000)
})

it("finds copies with their lines, several in one file, and not the place itself", () => {
  const other = `const a = 1\n\n${RENAMED}\n\nconst b = [1, 2]\n${LOAD}\n`
  const [own, others, none] = copiesOf([LOAD, other, "const a = { b: 1, c: [2, 3] }"], {
    startLine: 1,
    endLine: 8,
  })
  expect(own).toEqual([])
  expect(others).toEqual([
    { startLine: 3, endLine: 8, score: 1 },
    { startLine: 11, endLine: 18, score: 1 },
  ])
  expect(none).toEqual([])
})

it("gives changed copies a lower score", () => {
  const changed = LOAD.replace("return null", "break").replace("return input", "log()")
  const [, [copy]] = copiesOf([LOAD, changed], { startLine: 1, endLine: 8 }, 0.3) as [
    unknown,
    { score: number }[],
  ]
  expect(copy?.score).toBeGreaterThan(0.4)
  expect(copy?.score).toBeLessThan(1)
})

it("handles an unclosed comment and empty text", () => {
  expect(structure("")).toEqual([])
  expect(structure("/* a\nb c d e f g h i j")).toEqual([])
})

it("knows code from documents and data", () => {
  expect(["a.ts", "b.vue", "c.cs", "d.sql"].filter((file) => !isCode(file))).toEqual([])
  expect(["a.md", "b.json", "c.yaml", "d.csv"].filter(isCode)).toEqual([])
})
