import { describe, expect, it } from "@effect/vitest"
import { Effect, Option } from "effect"

import { IdentifierExtractor } from "../domain/ports.js"
import { IdentifierExtractorLive } from "./identifier-extractor.js"

/** Run an effect that needs the IdentifierExtractor service, supplying the live layer. */
const withExtractor = <A>(
  fn: (svc: typeof IdentifierExtractor.Service) => Effect.Effect<A, never>,
) =>
  Effect.gen(function* () {
    const svc = yield* IdentifierExtractor
    return yield* fn(svc)
  }).pipe(Effect.provide(IdentifierExtractorLive))

/** Extract from a file that is a single chunk. */
const extractFromFile = (svc: typeof IdentifierExtractor.Service, file: string, text: string) =>
  svc.extractIdentifiers(file, text, [
    {
      id: file,
      idx: 0,
      file,
      startLine: 1,
      endLine: 1,
      startOffset: 0,
      endOffset: text.length,
      text,
    },
  ])

describe("IdentifierExtractor service", () => {
  it.effect("extracts a top-level function declaration from a .ts file", () =>
    Effect.gen(function* () {
      const result = yield* withExtractor((svc) =>
        extractFromFile(svc, "foo.ts", "function foo() {}"),
      )
      expect(result).toEqual([{ name: "foo", kind: "function", chunkIndex: 0 }])
    }),
  )

  it.effect("extracts a top-level class declaration from a .ts file", () =>
    Effect.gen(function* () {
      const result = yield* withExtractor((svc) =>
        extractFromFile(svc, "Foo.ts", "class MyClass {}"),
      )
      expect(result).toEqual([{ name: "MyClass", kind: "type", chunkIndex: 0 }])
    }),
  )

  it.effect("captures an arrow function via the surrounding variable_declarator", () =>
    Effect.gen(function* () {
      const result = yield* withExtractor((svc) =>
        extractFromFile(svc, "a.ts", "const foo = () => 1"),
      )
      expect(result).toEqual([{ name: "foo", kind: "value", chunkIndex: 0 }])
    }),
  )

  it.effect("returns an empty array when no identifiable constructs are present", () =>
    Effect.gen(function* () {
      const result = yield* withExtractor((svc) => extractFromFile(svc, "a.ts", "42"))
      expect(result).toEqual([])
    }),
  )

  it.effect("extracts method definitions inside a class", () =>
    Effect.gen(function* () {
      const result = yield* withExtractor((svc) =>
        extractFromFile(svc, "a.ts", "class A { greet() {} }"),
      )
      expect(result).toEqual([
        { name: "A", kind: "type", chunkIndex: 0 },
        { name: "greet", kind: "function", chunkIndex: 0 },
      ])
    }),
  )

  it.effect("dispatches to the TSX parser for .tsx files", () =>
    Effect.gen(function* () {
      // A simple JSX element. The strict TypeScript parser would treat <div>
      // as a type-argument comparison and fail to produce a clean tree, but
      // the TSX parser handles JSX natively. We just assert the service
      // returns a non-empty list -- if the dispatch is wrong, the TSX
      // content would be parsed by the wrong grammar and most identifiers
      // would be missing or the parse would produce ERROR nodes.
      const result = yield* withExtractor((svc) =>
        extractFromFile(svc, "Component.tsx", 'function Card() { return <div className="x" /> }'),
      )
      expect(result.map((i) => i.name)).toContain("Card")
    }),
  )

  it.effect("extracts Python functions, classes, and type aliases", () =>
    Effect.gen(function* () {
      const result = yield* withExtractor((svc) =>
        extractFromFile(
          svc,
          "example.py",
          "def parse_value():\n    pass\n\nclass ParsedValue:\n    pass\n\ntype Value = int\n",
        ),
      )
      expect(result).toEqual([
        { name: "parse_value", kind: "function", chunkIndex: 0 },
        { name: "ParsedValue", kind: "type", chunkIndex: 0 },
        { name: "Value", kind: "type", chunkIndex: 0 },
      ])
    }),
  )

  it.effect("extracts Python value bindings without indexing mutation targets", () =>
    Effect.gen(function* () {
      const result = yield* withExtractor((svc) =>
        extractFromFile(
          svc,
          "example.py",
          [
            "value = 1",
            "typed: int = 2",
            "first, second = pair",
            "[head, *tail] = values",
            "self.attribute = 3",
            "items[0] = 4",
          ].join("\n"),
        ),
      )
      expect(result).toEqual([
        { name: "value", kind: "value", chunkIndex: 0 },
        { name: "typed", kind: "value", chunkIndex: 0 },
        { name: "first", kind: "value", chunkIndex: 0 },
        { name: "second", kind: "value", chunkIndex: 0 },
        { name: "head", kind: "value", chunkIndex: 0 },
        { name: "tail", kind: "value", chunkIndex: 0 },
      ])
    }),
  )

  it.effect("extracts Rust functions, types, and values", () =>
    Effect.gen(function* () {
      const result = yield* withExtractor((svc) =>
        extractFromFile(
          svc,
          "example.rs",
          "fn parse_value() {}\nstruct ParsedValue;\nconst LIMIT: usize = 10;",
        ),
      )
      expect(result).toEqual([
        { name: "parse_value", kind: "function", chunkIndex: 0 },
        { name: "ParsedValue", kind: "type", chunkIndex: 0 },
        { name: "LIMIT", kind: "value", chunkIndex: 0 },
      ])
    }),
  )

  it.effect("reads the scripts of components", () =>
    Effect.gen(function* () {
      const text = `<template><Item @click="load" /></template>
<script setup lang="ts">
import Item from "./Item.vue"

/** Loads. */
function load() {
  first()
  second()
}
</script>`
      const names = yield* withExtractor((svc) => extractFromFile(svc, "src/App.vue", text))
      expect(names).toEqual([{ name: "load", kind: "function", chunkIndex: 0 }])
      expect(yield* withExtractor((svc) => svc.extractModule("src/App.vue", text))).toEqual({
        imports: [{ from: "./Item.vue", names: ["Item"] }],
      })
      expect(
        yield* withExtractor((svc) =>
          svc.enclosingDeclarations("src/App.vue", text, [{ startLine: 7, endLine: 8 }]),
        ),
      ).toEqual([Option.some({ name: "load", startLine: 5, endLine: 9 })])
    }),
  )

  it.effect("returns empty for non-code file extensions", () =>
    Effect.gen(function* () {
      const result = yield* withExtractor((svc) =>
        extractFromFile(svc, "README.md", "# Markdown heading"),
      )
      expect(result).toEqual([])
    }),
  )
})

describe("IdentifierExtractor.enclosingDeclarations", () => {
  /** Enclosing declarations as `name start-end`, or null for a range without one. */
  const enclosing = (file: string, text: string, ranges: readonly (readonly [number, number])[]) =>
    withExtractor((svc) =>
      svc.enclosingDeclarations(
        file,
        text,
        ranges.map(([startLine, endLine]) => ({ startLine, endLine })),
      ),
    ).pipe(
      Effect.map((found) =>
        found.map(
          Option.match({
            onNone: () => null,
            onSome: ({ name, startLine, endLine }) => `${name} ${startLine}-${endLine}`,
          }),
        ),
      ),
    )

  it.effect("does not add a file header to the first declaration", () =>
    Effect.gen(function* () {
      const body = "function leftPad(text) {\n  return pad(text)\n}\n"
      const header = "/*\n * License\n */\n\n"
      expect(
        yield* enclosing("a.js", `${header}// Pads.\n${body}`, [
          [1, 6],
          [6, 6],
        ]),
      ).toEqual([null, "leftPad 5-8"])
      const rust = "fn helper() {\n    work();\n}\n"
      expect(yield* enclosing("a.rs", `//! Crate docs.\n${rust}`, [[3, 3]])).toEqual(["helper 2-4"])
      expect(yield* enclosing("a.rs", `#![allow(dead_code)]\n${rust}`, [[3, 3]])).toEqual([
        "helper 2-4",
      ])
      expect(yield* enclosing("a.rs", `/// One.\n/// Two.\n${rust}`, [[4, 4]])).toEqual([
        "helper 1-5",
      ])
    }),
  )

  it.effect("finds a declaration behind a sibling that has exactly the lines of the range", () =>
    Effect.gen(function* () {
      const text = "class A {\n  int b; String x =\n    f();\n}\n"
      expect(yield* enclosing("A.java", text, [[2, 2]])).toEqual(["x 2-3"])
    }),
  )

  const service = `import { a } from "a"

/** Handles requests. */
@Injectable()
export class Service {
  size = 1

  /** Starts it. */
  @Log()
  start() {
    first()
    second()
  } // started

  stop() {
    third()
    fourth()
  }
}

// Settings
export const settings = make(() => {
  fifth()
  sixth()
}); // end
`

  it.effect.each([
    ["a part of a method", [11, 12], "start 8-13"],
    ["the comment, the decorator, and the start of a method", [8, 11], "start 8-13"],
    ["only the comment of a method", [8, 8], "start 8-13"],
    ["the end of a method with the comment behind it", [12, 13], "start 8-13"],
    ["the end of a method and the start of the next one", [12, 16], "Service 3-19"],
    ["a complete method", [8, 13], "Service 3-19"],
    ["the comment and the start of an exported class", [3, 6], "Service 3-19"],
    ["the start of an exported constant", [21, 23], "settings 21-25"],
    ["the end of an exported constant", [24, 25], "settings 21-25"],
    ["a complete class", [3, 19], null],
    ["a complete constant", [21, 25], null],
    ["parts of two top-level declarations", [17, 23], null],
    ["the import and a complete class", [1, 19], null],
  ] as const)("names what surrounds %s", ([, range, expected]) =>
    Effect.gen(function* () {
      expect(yield* enclosing("a.ts", service, [range])).toEqual([expected])
    }),
  )

  const python = `class Parser:
    # Reads a file.
    @cached
    def read(self):
        a = 1
        return a

    def write(self):
        table = [
            1,
            2,
        ]
        self.rows = [
            3,
            4,
        ]
`
  const rust = `/// Adds.
/// Twice.
#[inline]
pub fn add() {
    one();
    two();
}

impl Display for Point<T> {
    fn show() {
        one();
    }
    fn hide() {
        two();
    }
}
`
  const go = `package main

// Point is a point.
type Point struct {
	x int
	y int
}

// Sum adds.
func (p Point) Sum() int {
	a := 1
	return a
}

const (
	first = 1
	second = 2
)
`
  const java = `class A {
  /** Runs. */
  @Override
  public void run() {
    one();
    two();
  }

  enum Kind {
    X,
    Y
  }
}
`
  const kotlin = `// Runs.
@Test
class A {
    fun run() {
        one()
        two()
    }
    val x by lazy {
        one()
        two()
    }
}
`
  const values = `const { a, b } = make(
  1,
  2,
)
function outer() {
  const inner = [
    1,
    2,
  ]
  return inner
}
`

  it.effect.each([
    ["a.py", [2, 5], "read 2-6", python],
    ["a.py", [6, 8], "Parser 1-16", python],
    ["a.py", [10, 11], "table 9-12", python],
    ["a.py", [14, 15], "write 8-16", python],
    ["a.rs", [1, 5], "add 1-7", rust],
    ["a.rs", [11, 13], "Point<T> 9-16", rust],
    ["a.go", [3, 5], "Point 3-7", go],
    ["a.go", [11, 12], "Sum 9-13", go],
    ["a.go", [16, 16], null, go],
    ["A.java", [2, 5], "run 2-7", java],
    ["A.java", [6, 10], "A 1-13", java],
    ["A.kt", [5, 5], "run 4-7", kotlin],
    ["A.kt", [7, 9], "A 1-12", kotlin],
    ["A.kt", [1, 4], "A 1-12", kotlin],
    ["a.tsx", [2, 3], null, values],
    ["a.js", [6, 7], "inner 6-9", values],
    ["a.js", [9, 10], "outer 5-11", values],
    ["README.md", [3, 3], null, "# A\n\ntext\n"],
    ["a.yaml", [2, 2], null, "a:\n  - 1\n  - 2\n"],
    ["a.ts", [1, 1], null, ""],
    ["a.ts", [4, 5], "b 3-6", "let = =\nclass A {\n  b() {\n    one()\n    two()\n  }\n}\n"],
  ] as const)("%s: lines %j are in %s", ([file, range, expected, text]) =>
    Effect.gen(function* () {
      expect(yield* enclosing(file, text, [range])).toEqual([expected])
    }),
  )

  it.effect("names a declaration that is the range itself when asked to", () =>
    Effect.gen(function* () {
      const text = "class Store {\n  load(id: string) { const part = id; return part }\n}\n"
      const ranges = [
        { startLine: 2, endLine: 2 },
        { startLine: 1, endLine: 3 },
        { startLine: 2, endLine: 4 },
      ]
      const named = (orEqual?: boolean) =>
        Effect.map(
          withExtractor((svc) => svc.enclosingDeclarations("a.ts", text, ranges, orEqual)),
          (found) => found.map((entry) => Option.getOrUndefined(entry)?.name),
        )
      expect(yield* named(true)).toEqual(["load", "Store", undefined])
      expect(yield* named()).toEqual(["Store", undefined, undefined])
    }),
  )

  it.effect("answers each range of a file on its own", () =>
    Effect.gen(function* () {
      expect(
        yield* enclosing("a.ts", service, [
          [11, 12],
          [3, 19],
          [15, 16],
        ]),
      ).toEqual(["start 8-13", null, "stop 15-18"])
    }),
  )
})

describe("IdentifierExtractor.extractModule", () => {
  const importsOf = (file: string, text: string) =>
    Effect.map(
      withExtractor((svc) => svc.extractModule(file, text)),
      ({ imports }) => imports,
    )

  it.effect("lists the names of TypeScript imports and exports with their module", () =>
    Effect.gen(function* () {
      const source = [
        'import Default, { runQuery as run, type Plan } from "./run-query.js"',
        "import * as Tools from '@scope/tools/text'",
        'export { mergeProjects } from "~/merge"',
        'export * from "./all"',
        'import "./side-effect"',
        "const from = 1",
      ].join("\n")
      expect(yield* importsOf("src/a.tsx", source)).toEqual([
        { from: "./run-query.js", names: ["Default", "runQuery", "run", "Plan"] },
        { from: "@scope/tools/text", names: ["Tools"] },
        { from: "~/merge", names: ["mergeProjects"] },
      ])
    }),
  )

  it.effect("lists the names of Python from-imports", () =>
    Effect.gen(function* () {
      const source = [
        "import os",
        "from . import config, logging as log",
        "from ..library.models import (Album,  # comment",
        "    Item)",
        "from beets.util import *",
      ].join("\n")
      expect(yield* importsOf("beets/ui/a.py", source)).toEqual([
        { from: ".", names: ["config", "logging"], aliases: ["log"] },
        { from: "..library.models", names: ["Album", "Item"] },
      ])
    }),
  )

  it.effect("lists Rust paths into the own crate, in use trees and in place", () =>
    Effect.gen(function* () {
      const source = [
        "use std::io::Read;",
        "use crate::display::{self, color::Rgb, window::{Window as Win, *}};",
        "use super::cell::*;",
        "fn draw(size: crate::term::Size) { crate::display::Display::new(size) }",
      ].join("\n")
      expect(yield* importsOf("src/a.rs", source)).toEqual([
        { from: "crate::display", names: ["display"] },
        { from: "crate::display::color::Rgb", names: ["Rgb"] },
        { from: "crate::display::window::Window", names: ["Window", "Win"] },
        { from: "crate::term::Size", names: ["Size"] },
        { from: "crate::display::Display::new", names: ["new"] },
      ])
    }),
  )

  it.effect("reads the package name and nothing from other files", () =>
    Effect.gen(function* () {
      const extract = (file: string, text: string) =>
        withExtractor((svc) => svc.extractModule(file, text))
      expect(yield* extract("web/package.json", '{ "name": "@scope/web" }')).toEqual({
        packageName: "@scope/web",
        imports: [],
      })
      expect(yield* extract("package.json", "{ broken")).toEqual({ imports: [] })
      expect(yield* extract("Main.java", "import a.b.C;")).toEqual({ imports: [] })
      expect(yield* extract("notes.md", 'import { a } from "./b"')).toEqual({ imports: [] })
    }),
  )
})
