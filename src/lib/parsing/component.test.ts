import { expect, it } from "@effect/vitest"

import { readComponent } from "./component.js"

/** Code that is left for the parser, without the blanks. */
const codeOf = (text: string) => readComponent(text).script.trim()

it("keeps the code of all scripts at its place", () => {
  const text = `<script module lang="ts">
export const size = 1
</script>\r
<script setup lang="ts" generic="T extends Record<string, number>">
const emoji = "😀", count = size
</script>
<template><p>😀 {{ count }}</p></template>
`
  const { script, sections } = readComponent(text)
  expect(script).toHaveLength(text.length)
  expect(script.split("\n")).toHaveLength(text.split("\n").length)
  for (const code of ["export const size = 1", 'const emoji = "😀", count = size'])
    expect(script.indexOf(code)).toBe(text.indexOf(code))
  expect(script).not.toMatch(/[<>]/u)
  expect(sections.map(({ isScript, start, end }) => [isScript, text.slice(start, end)])).toEqual([
    [true, text.slice(0, text.indexOf("\r"))],
    [false, "\r\n"],
    [true, text.slice(text.indexOf("<script setup"), text.indexOf("\n<template>"))],
    [false, "\n"],
    [false, "<template><p>😀 {{ count }}</p></template>\n"],
  ])
})

it.each([
  ["", "a()"],
  [' lang="ts"', "a()"],
  [" lang='tsx' setup", "a()"],
  [' context="module"', "a()"],
  [' type="module"', "a()"],
  [' type="text/javascript"', "a()"],
  [' type="application/ld+json"', ""],
  [' type="text/x-template"', ""],
  [' lang="coffee"', ""],
])("reads <script%s> as %j", (attributes, code) => {
  expect(codeOf(`<script${attributes}>a()</script>`)).toBe(code)
})

it("does not mistake other tags and attributes for scripts", () => {
  expect(codeOf("<script-loader>a()</script-loader><script>b()</script>")).toBe("b()")
  expect(codeOf('<script src="./a.ts" />\n<script>b()</script>')).toBe("b()")
  expect(codeOf('<script data-type="x" lang="ts">a()</script>')).toBe("a()")
})

it("ignores a comment of several lines, but not text that only looks like the start of one", () => {
  expect(codeOf("<!--\nPut <script> first:\n-->\n<script>a()</script>")).toBe("a()")
  expect(codeOf("<p>{'<!--'}</p>\n<script>a()</script>")).toBe("a()")
})

it.each(["<script ", "<script>", "<!-- ", '<script a="'])(
  "reads many %j in a short time",
  (part) => {
    const text = part.repeat(100_000)
    const start = performance.now()
    expect(readComponent(text).script).toHaveLength(text.length)
    expect(performance.now() - start).toBeLessThan(2_000)
  },
)

it("ignores scripts in comments, without an end, and in files without any", () => {
  expect(codeOf("<!-- <script>a()</script> --><script>b()</script>")).toBe("b()")
  expect(codeOf("<script>a()")).toBe("")
  expect(codeOf("<p>text</p>")).toBe("")
  expect(readComponent("").sections).toEqual([])
})
