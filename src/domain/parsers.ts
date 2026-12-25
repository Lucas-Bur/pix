import { Schema } from "effect"

/** Runtime schema for the languages and document types whose parser can be installed. */
export const ParserNameSchema = Schema.Literals([
  "typescript",
  "python",
  "rust",
  "java",
  "kotlin",
  "go",
  "c",
  "cpp",
  "pdf",
])

/** Language or document type whose parser can be installed. */
export type ParserName = typeof ParserNameSchema.Type

/** Language whose parser is a tree-sitter grammar. */
export type LanguageName = Exclude<ParserName, "pdf">

/** What pix knows about every parser. */
interface ParserInfo {
  /** Language and file types as shown to the user. */
  readonly label: string
  /** Raise `INDEX_CONTENT_VERSION` when a new version parses files differently. */
  readonly version: string
  /** Approximate size on disk in megabytes, rounded up. */
  readonly megabytes: number
}

/** Pinned npm package of a tree-sitter grammar. All of them are MIT-licensed. */
interface GrammarPackage extends ParserInfo {
  readonly packageName: string
  /** SHA-256 of the package archive on registry.npmjs.org. */
  readonly hash: string
}

/** Pinned npm packages of the PDF parser, one for each system. */
interface PdfPackages extends ParserInfo {
  /** Name of the build and SHA-256 of its archive by operating system and processor. */
  readonly builds: Readonly<Record<string, { readonly target: string; readonly hash: string }>>
}

/** All parsers that `pix parser` offers. */
export const PARSERS: Readonly<Record<LanguageName, GrammarPackage> & { pdf: PdfPackages }> = {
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
  // LiteParse by LlamaIndex, Apache-2.0. It contains PDFium.
  pdf: {
    label: "PDF documents",
    version: "2.26.0",
    megabytes: 35,
    builds: {
      "darwin-arm64": {
        target: "darwin-arm64",
        hash: "6b8e1e708f3a03bdbcc64e1b2b179ea986b87be56849f9cca557310e75552747",
      },
      "darwin-x64": {
        target: "darwin-x64",
        hash: "2248618b801726dbca80c0f56b2e92ad09800ff18c2c59468f56d1c254800188",
      },
      "linux-arm64": {
        target: "linux-arm64-gnu",
        hash: "a032e75d704b941141989ba6c5cc94a4579974782021ec8443381aa22538d071",
      },
      "linux-x64": {
        target: "linux-x64-gnu",
        hash: "7c74e1f1f1aa59da4fc2093679f7657fc147f0da105a881aeb8aaadbedaf136a",
      },
      "win32-arm64": {
        target: "win32-arm64-msvc",
        hash: "a058c6dd245ab4c22d48fb2570bece1c15796fc6f9589cd6d04297deb2378711",
      },
      "win32-x64": {
        target: "win32-x64-msvc",
        hash: "b4dc5a5bf4c246d7aad5177349b19c31711f015dd113f51d12bbe7b35201ad8a",
      },
    },
  },
}

/** Grammar of a file type. The TypeScript parser has a second one for files with JSX. */
export type Grammar = LanguageName | "tsx"

/** Parser that contains a grammar. */
export const parserOf = (grammar: Grammar): ParserName =>
  grammar === "tsx" ? "typescript" : grammar

/** Npm package that contains a parser for a system such as `linux-x64`. */
export const parserPackage = (
  name: ParserName,
  system: string,
): Pick<GrammarPackage, "packageName" | "version" | "hash"> => {
  if (name !== "pdf") return PARSERS[name]
  const { version, builds } = PARSERS.pdf
  const build = builds[system]
  if (!build) throw new Error(`There is none for ${system}`)
  return { packageName: `@llamaindex/liteparse-${build.target}`, version, hash: build.hash }
}
