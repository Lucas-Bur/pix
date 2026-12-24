import type Parser from "tree-sitter"

import type { Chunk } from "../../domain/chunk.js"
import type { Identifier, IdentifierKind } from "../../domain/identifier.js"
import { parseTreeSitterSource } from "./tree-sitter.js"

const BINDING_NAME_NODE_TYPES = new Set(["identifier", "shorthand_property_identifier_pattern"])

const BINDING_CONTAINER_NODE_TYPES = new Set([
  "object_pattern",
  "array_pattern",
  "rest_pattern",
  "pattern_list",
  "list_pattern",
  "tuple_pattern",
  "list_splat_pattern",
  "dictionary_splat_pattern",
  "multi_variable_declaration",
])

/**
 * Collect the nodes of all names that a TypeScript, Python, or Kotlin pattern binds. Mutation
 * targets such as Python attributes and subscripts return an empty array because they introduce no
 * name.
 */
const collectBoundNames = (node: Parser.SyntaxNode | null): readonly Parser.SyntaxNode[] => {
  if (node === null) return []
  if (BINDING_NAME_NODE_TYPES.has(node.type)) return [node]
  if (BINDING_CONTAINER_NODE_TYPES.has(node.type))
    return node.namedChildren.flatMap(collectBoundNames)

  switch (node.type) {
    case "pair_pattern":
    case "pair":
      return collectBoundNames(node.childForFieldName("value"))
    case "assignment_pattern":
      return collectBoundNames(node.childForFieldName("left"))
    case "variable_declaration":
      return collectBoundNames(node.namedChild(0))
    default:
      return []
  }
}

/**
 * Name inside a C or C++ declarator, which wraps it in pointers, parameters, and initial values:
 * `*ns::Foo::run(int a)` declares `run`.
 */
const declaratorName = (node: Parser.SyntaxNode): readonly Parser.SyntaxNode[] => {
  if (/(?:^|_)identifier$/u.test(node.type) && node.type !== "qualified_identifier") return [node]
  if (node.type === "destructor_name" || node.type === "operator_name") return [node]
  const inner =
    node.childForFieldName("declarator") ??
    node.childForFieldName("name") ??
    // References and parentheses have no field for what they contain.
    node.namedChildren.find(({ type }) => /(?:declarator|identifier)$/u.test(type))
  return inner ? declaratorName(inner) : []
}

/**
 * Find the name nodes of a declaration. Most declarations use `name`; TypeScript variable
 * declarators may destructure through `name`, Python assignments bind through `left`, the Python
 * grammar exposes a type alias name as its first named child, and Kotlin's `property_declaration` /
 * `enum_entry` carry no `name` field at all -- the bound name sits in their first named child
 * (`variable_declaration`, possibly a `multi_variable_declaration` destructuring pattern, or a
 * plain `identifier`). C declares functions and variables through a `declarator`.
 */
export const nameNodes = (node: Parser.SyntaxNode): readonly Parser.SyntaxNode[] => {
  switch (node.type) {
    case "assignment":
      return collectBoundNames(node.childForFieldName("left"))
    case "variable_declarator":
      return collectBoundNames(node.childForFieldName("name"))
    case "struct_specifier":
    case "union_specifier":
    case "enum_specifier":
    case "class_specifier":
      // `struct foo x;` only uses the name.
      return node.childForFieldName("body") ? node.childrenForFieldName("name") : []
    case "property_declaration":
      // C# has a field for the name.
      return node.childForFieldName("name")
        ? node.childrenForFieldName("name")
        : collectBoundNames(node.namedChild(0))
    case "enum_entry":
      return collectBoundNames(node.namedChild(0))
    case "impl_item":
      return node.childrenForFieldName("type")
    case "type_alias_statement":
      return node.namedChildren.slice(0, 1)
    default: {
      // Go declares several names at once: `const min, max = 1, 10`.
      const names = node.childrenForFieldName("name").filter(({ isNamed }) => isNamed)
      return names.length > 0
        ? names
        : node
            .childrenForFieldName("declarator")
            .filter(({ isNamed }) => isNamed)
            .flatMap(declaratorName)
    }
  }
}

/** A declared name and the offset where the name itself starts. */
interface DeclaredName {
  readonly name: string
  readonly kind: IdentifierKind
  readonly offset: number
}

/** List the names declared below `root`, including nested declarations. */
const declaredNames = (
  root: Parser.SyntaxNode,
  mapKind: Record<string, IdentifierKind>,
  text: string,
): readonly DeclaredName[] =>
  // The native search has no recursion limit, unlike a walk in JavaScript over a deeply nested file.
  root.descendantsOfType(Object.keys(mapKind)).flatMap((node) =>
    nameNodes(node).map(({ startIndex, endIndex }) => ({
      name: text.slice(startIndex, endIndex),
      kind: mapKind[node.type]!,
      offset: startIndex,
    })),
  )

/**
 * Parse a whole file and list the names it declares, including nested ones.
 *
 * `mapKind` selects the declaration nodes of the grammar. `chunks` are the chunks of this file, and
 * `chunkIndex` in the result is a position in that array. A name belongs to the chunk that contains
 * the name itself, even if the declaration starts in an earlier chunk. Overlapping chunks each get
 * the name, and a name outside all chunks is left out.
 *
 * The chunks are not parsed on their own, because a part of a class body is not valid code and the
 * parser would miss most of its declarations. The exception is a file in which the parser finds no
 * structure at all: its chunks still reveal names there, so they are parsed as well. The same name
 * can then appear twice for a chunk.
 */
export const extractIdentifiers = (
  parser: Parser,
  mapKind: Record<string, IdentifierKind>,
  text: string,
  chunks: readonly Pick<Chunk, "startOffset" | "endOffset">[],
): readonly Identifier[] => {
  const root = parseTreeSitterSource(parser, text).rootNode
  const names = declaredNames(root, mapKind, text)

  return chunks.flatMap(({ startOffset, endOffset }, chunkIndex) => {
    const inChunk = names.filter(({ offset }) => startOffset <= offset && offset < endOffset)
    if (root.type === "ERROR") {
      const chunkText = text.slice(startOffset, endOffset)
      const chunkRoot = parseTreeSitterSource(parser, chunkText).rootNode
      inChunk.push(...declaredNames(chunkRoot, mapKind, chunkText))
    }
    return inChunk.map(({ name, kind }) => ({ name, kind, chunkIndex }))
  })
}
