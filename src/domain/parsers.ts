import { Schema } from "effect"

/** Runtime schema for the languages whose parser can be installed. */
export const ParserNameSchema = Schema.Literals([
  "typescript",
  "python",
  "rust",
  "java",
  "kotlin",
  "go",
  "c",
  "cpp",
])

/** Language whose parser can be installed. */
export type ParserName = typeof ParserNameSchema.Type

/** Pinned npm package of a tree-sitter grammar. All of them are MIT-licensed. */
interface ParserPackage {
  /** Language and file types as shown to the user. */
  readonly label: string
  readonly packageName: string
  /** Raise `INDEX_CONTENT_VERSION` when a new version parses files differently. */
  readonly version: string
  /** SHA-256 of the package archive on registry.npmjs.org. */
  readonly hash: string
  /** Approximate size on disk in megabytes, rounded up. */
  readonly megabytes: number
}

/** All parsers that `pix parser` offers. */
export const PARSERS: Readonly<Record<ParserName, ParserPackage>> = {
  typescript: {
    label: "TypeScript and JavaScript (also in Vue and Svelte)",
    packageName: "tree-sitter-typescript",
    version: "0.23.2",
    hash: "0fdf63c35930a75885145d75ee63cb879da2d49db9bfe454bd8e60b08ba778a1",
    megabytes: 3,
  },
  python: {
    label: "Python",
    packageName: "tree-sitter-python",
    version: "0.25.0",
    hash: "63b76b3fa8181fd79eaad4abcdb21e2babcb504dbfc7710a89934fa456d26096",
    megabytes: 1,
  },
  rust: {
    label: "Rust",
    packageName: "tree-sitter-rust",
    version: "0.24.0",
    hash: "4248da0b9ea40fec13ef010822e7b92a9d1ebdf74f6f2733539b1dbbb086c5bb",
    megabytes: 2,
  },
  java: {
    label: "Java",
    packageName: "tree-sitter-java",
    version: "0.23.5",
    hash: "6b6c1b62605f9d8bb80efd2ebe5951a87b182faafa3eeb67c460a667818551b6",
    megabytes: 1,
  },
  kotlin: {
    label: "Kotlin",
    packageName: "@tree-sitter-grammars/tree-sitter-kotlin",
    version: "1.1.0",
    hash: "28916be3fdb0487dbd4fd0ea62281f969f15cab2bf13132ceb18d2fb167aa697",
    megabytes: 4,
  },
  go: {
    label: "Go",
    packageName: "tree-sitter-go",
    version: "0.25.0",
    hash: "f7265544d6b297797dc3675c02b76fb182c177ce29fda10ac1f36e9ab33fd90e",
    megabytes: 1,
  },
  c: {
    label: "C (.c only, headers use the C++ parser)",
    packageName: "tree-sitter-c",
    version: "0.23.6",
    hash: "88175d4425037ec0026233a44f82064a676573b1fd748fc709ae607332151243",
    megabytes: 1,
  },
  cpp: {
    label: "C++ and C headers",
    packageName: "tree-sitter-cpp",
    version: "0.23.4",
    hash: "615d152f70e7a6bed8f15a93c3c0c264c40dc71c1b6a1445646fff9439e776bc",
    megabytes: 4,
  },
}

/** Grammar of a file type. The TypeScript parser has a second one for files with JSX. */
export type Grammar = ParserName | "tsx"

/** Parser that contains a grammar. */
export const parserOf = (grammar: Grammar): ParserName =>
  grammar === "tsx" ? "typescript" : grammar
