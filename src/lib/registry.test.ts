import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import * as FileSystem from "effect/FileSystem"

import { buildExtensionRegistry } from "./registry.js"

/**
 * Stub FileSystem layer. The skip processor never reads the FS, so any implementation suffices --
 * we just need the service in scope for the type check.
 */
const noopFileSystemLayer = FileSystem.layerNoop({})

describe("buildExtensionRegistry", () => {
  it("includes all default extensions with no skip", () => {
    const registry = buildExtensionRegistry([])
    // Code: TS-flavored have grammars, others null
    expect(Object.keys(registry)).toContain(".ts")
    expect(Object.keys(registry)).toContain(".py")
    expect(Object.keys(registry)).toContain(".md")
    expect(Object.keys(registry)).toContain(".json")
  })

  it("provides a grammar for TypeScript extensions (strict TS for .ts/.js, TSX for .tsx/.jsx)", () => {
    const registry = buildExtensionRegistry([])
    expect(registry[".ts"]?.grammar).not.toBeNull()
    expect(registry[".tsx"]?.grammar).not.toBeNull()
    expect(registry[".js"]?.grammar).not.toBeNull()
    expect(registry[".jsx"]?.grammar).not.toBeNull()
  })

  it("does not provide a grammar for non-code extensions", () => {
    const registry = buildExtensionRegistry([])
    expect(registry[".md"]?.grammar).toBeNull()
    expect(registry[".json"]?.grammar).toBeNull()
    expect(registry[".txt"]?.grammar).toBeNull()
    expect(registry[".yaml"]?.grammar).toBeNull()
  })

  it("provides grammars for Python and Rust", () => {
    const registry = buildExtensionRegistry([])
    expect(registry[".py"]?.grammar).not.toBeNull()
    expect(registry[".py"]?.mapKind).toBeDefined()
    expect(registry[".rs"]?.grammar).not.toBeNull()
    expect(registry[".rs"]?.mapKind).toBeDefined()
  })

  it("provides grammars for Java and Kotlin", () => {
    const registry = buildExtensionRegistry([])
    expect(registry[".java"]?.grammar).not.toBeNull()
    expect(registry[".java"]?.mapKind).toBeDefined()
    expect(registry[".kt"]?.grammar).not.toBeNull()
    expect(registry[".kt"]?.mapKind).toBeDefined()
    expect(registry[".kts"]?.grammar).not.toBeNull()
    expect(registry[".kts"]?.mapKind).toBeDefined()
  })

  it.each([
    ".go",
    ".vue",
    ".svelte",
    ".mjs",
    ".cjs",
    ".mts",
    ".cts",
    ".pyi",
    ".c",
    ".h",
    ".cc",
    ".cpp",
    ".hpp",
  ])("provides a grammar for %s", (extension) => {
    const entry = buildExtensionRegistry([])[extension]
    expect(entry?.grammar).not.toBeNull()
    expect(entry?.mapKind).toBeDefined()
  })

  it.each([".cs", ".sql", ".rb", ".php", ".swift", ".astro", ".gradle", ".properties", ".adoc"])(
    "reads %s as text",
    (extension) => {
      expect(buildExtensionRegistry([])[extension]?.grammar).toBeNull()
    },
  )

  it("overrides skip extensions to a fail-fast processor and null grammar", () => {
    const registry = buildExtensionRegistry([".md", ".ts"])
    // The override replaces the entry -- skip processor + null grammar
    expect(registry[".md"]?.grammar).toBeNull()
    // processor becomes skipProcessor -- calling it must fail with UnsupportedFormat.
    // The skip effect is synchronous; provide a stub FileSystem so the type
    // check passes (the FS is never read at runtime).
    const program = Effect.flip(registry[".md"]!.processor("foo.md"))
    const error = Effect.runSync(Effect.provide(program, noopFileSystemLayer))
    expect(error._tag).toBe("UnsupportedFormat")
    if (error._tag === "UnsupportedFormat") {
      expect(error.extension).toBe(".md")
    }
  })

  it("does not affect non-skipped extensions", () => {
    const registry = buildExtensionRegistry([".md"])
    expect(registry[".ts"]?.grammar).not.toBeNull()
  })
})
