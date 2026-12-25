import { Option, Schema } from "effect"
import type Parser from "tree-sitter"

import type { FileModule, ModuleImport } from "../../domain/import-names.js"
import { parseTreeSitterSource } from "./tree-sitter.js"

const decodePackage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ name: Schema.String })),
)

/** Name of the package that a `package.json` describes. */
export const packageModule = (text: string): FileModule => ({
  ...Option.match(decodePackage(text), {
    onNone: () => ({}),
    onSome: ({ name }) => ({ packageName: name }),
  }),
  imports: [],
})

const SCRIPT_CLAUSES = new Set(["import_clause", "export_clause", "namespace_export"])

/** `import { a as b } from "./x"` and `export { a } from "./x"` in TypeScript and JavaScript. */
const scriptImports = (root: Parser.SyntaxNode): readonly ModuleImport[] =>
  root.descendantsOfType(["import_statement", "export_statement"]).flatMap((statement) => {
    const from = statement.childForFieldName("source")?.text.slice(1, -1)
    const names = statement.namedChildren
      .filter(({ type }) => SCRIPT_CLAUSES.has(type))
      .flatMap((clause) => clause.descendantsOfType("identifier").map(({ text }) => text))
    return from && names.length > 0 ? [{ from, names }] : []
  })

/** `from .x import a as b` in Python. */
const pythonImports = (root: Parser.SyntaxNode): readonly ModuleImport[] =>
  root.descendantsOfType("import_from_statement").flatMap((statement) => {
    const from = statement.childForFieldName("module_name")?.text
    const imported = statement.childrenForFieldName("name")
    const names = imported.map((name) => (name.childForFieldName("name") ?? name).text)
    const aliases = imported.flatMap((name) => name.childForFieldName("alias")?.text ?? [])
    if (!from || names.length === 0) return []
    return [{ from, names, ...(aliases.length > 0 && { aliases }) }]
  })

/** Paths of a Rust `use` tree. A wildcard names nothing. */
const rustPaths = (node: Parser.SyntaxNode, prefix = ""): readonly ModuleImport[] => {
  const pathOf = (field: string) => `${prefix}${node.childForFieldName(field)?.text ?? ""}`
  switch (node.type) {
    case "use_list":
      return node.namedChildren.flatMap((child) => rustPaths(child, prefix))
    case "scoped_use_list": {
      const list = node.childForFieldName("list")
      return list ? rustPaths(list, `${pathOf("path")}::`) : []
    }
    case "use_as_clause": {
      const alias = node.childForFieldName("alias")?.text ?? ""
      const from = pathOf("path")
      return [{ from, names: [from.split("::").at(-1)!, alias] }]
    }
    case "use_wildcard":
      return []
    default: {
      // `a::{self}` imports `a` itself.
      const from = `${prefix}${node.text}`.replace(/::self$/u, "")
      return [{ from, names: [from.split("::").at(-1)!] }]
    }
  }
}

/** Paths into the own crate, in `use` declarations and in place: `crate::display::Display::new()`. */
const rustImports = (root: Parser.SyntaxNode): readonly ModuleImport[] =>
  root
    .descendantsOfType(["use_declaration", "scoped_identifier", "scoped_type_identifier"])
    .flatMap((node) => {
      if (node.type === "use_declaration") {
        const argument = node.childForFieldName("argument")
        return argument ? rustPaths(argument) : []
      }
      // Parts of a longer path and of a `use` tree are covered by the node around them.
      return /^(?:scoped|use)_/u.test(node.parent?.type ?? "") ? [] : rustPaths(node)
    })
    .filter(({ from }) => /^(?:crate|self|super)(?:::\w+)+$/u.test(from))

/** Reads the imports of each language with a known module system, by file extension. */
const READERS: Readonly<Record<string, typeof scriptImports>> = {
  ".ts": scriptImports,
  ".mts": scriptImports,
  ".cts": scriptImports,
  ".tsx": scriptImports,
  ".js": scriptImports,
  ".mjs": scriptImports,
  ".cjs": scriptImports,
  ".jsx": scriptImports,
  ".vue": scriptImports,
  ".svelte": scriptImports,
  ".py": pythonImports,
  ".rs": rustImports,
}

/** Parse a file and list its imports with the names they mention. Other languages have none. */
export const extractImports = (
  parser: Parser,
  extension: string,
  text: string,
): readonly ModuleImport[] =>
  READERS[extension]?.(parseTreeSitterSource(parser, text).rootNode) ?? []
