import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"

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

  it.effect("returns empty for non-code file extensions", () =>
    Effect.gen(function* () {
      const result = yield* withExtractor((svc) =>
        extractFromFile(svc, "README.md", "# Markdown heading"),
      )
      expect(result).toEqual([])
    }),
  )
})
