import { Option } from "effect"
import type Parser from "tree-sitter"

import type { IdentifierKind } from "../../domain/identifier.js"
import type { EnclosingDeclaration, LineRange } from "../../domain/query.js"
import { nameNodes } from "./identifier-extractor.js"
import { LEADING_NODE } from "./tree-sitter.js"

/** Syntax node with the comments and decorators in front of it. */
interface Block extends LineRange {
  readonly node: Parser.SyntaxNode
}

const contains = (outer: LineRange, { startLine, endLine }: LineRange): boolean =>
  outer.startLine <= startLine && endLine <= outer.endLine

/** Comments such as `//!` and `#![...]` in Rust describe the file or block that they are in. */
const isInner = ({ type, startIndex }: Parser.SyntaxNode, text: string): boolean =>
  type === "inner_attribute_item" || /^\/[/*]!/u.test(text.slice(startIndex, startIndex + 3))

/** Last line with text of a node. Line comments in Rust include the line break after them. */
const lastLine = ({ endPosition, startPosition }: Parser.SyntaxNode): number =>
  endPosition.column === 0 && endPosition.row > startPosition.row
    ? endPosition.row
    : 1 + endPosition.row

/**
 * First line of the comments and decorators that belong to the node after `node`, which is one of
 * them. `known` is the first line so far. A comment behind other code (`gap` of 0) starts nothing.
 */
const leadingStart = (
  node: Parser.SyntaxNode,
  text: string,
  known: number | undefined,
  line: number,
  gap: number,
): number | undefined => {
  if (isInner(node, text)) return undefined
  return known ?? (gap > 0 ? line : undefined)
}

/** Children of a node. Comments belong to the child after them, unless a blank line is between. */
const childBlocks = (parent: Block, text: string): readonly Block[] => {
  const parentLine = 1 + parent.node.startPosition.row
  const blocks: Block[] = []
  let leadingLine: number | undefined
  let previousLine = 0
  for (const node of parent.node.children) {
    const ownLine = 1 + node.startPosition.row
    // `export class A` and `class A` in it start together, so they share the comments before them.
    const line = ownLine === parentLine ? parent.startLine : ownLine
    const gap = ownLine - previousLine
    previousLine = lastLine(node)
    if (gap > 1) leadingLine = undefined
    if (LEADING_NODE.test(node.type)) {
      leadingLine = leadingStart(node, text, leadingLine, line, gap)
    } else if (node.isNamed) {
      blocks.push({ node, startLine: leadingLine ?? line, endLine: 1 + node.endPosition.row })
      leadingLine = undefined
    }
  }
  return blocks
}

/**
 * Find the smallest named declaration around each range that has all its lines and more, or with
 * `orEqual` the outermost one that has exactly its lines. Whole lines are compared, so `export`, a
 * semicolon, or a comment behind the declaration make no difference. `mapKind` selects the
 * declaration nodes of the grammar.
 */
export const enclosingDeclarations = (
  root: Parser.SyntaxNode,
  mapKind: Record<string, IdentifierKind>,
  text: string,
  ranges: readonly LineRange[],
  orEqual = false,
): readonly Option.Option<EnclosingDeclaration>[] => {
  // Reading the children of a node is slow for long lists, and the ranges share most parents.
  const known = new Map<number, readonly Block[]>()
  const childrenOf = (block: Block): readonly Block[] => {
    const blocks = known.get(block.node.id) ?? childBlocks(block, text)
    known.set(block.node.id, blocks)
    return blocks
  }
  const file: Block = {
    node: root,
    startLine: 1 + root.startPosition.row,
    endLine: 1 + root.endPosition.row,
  }
  return ranges.map((range) => {
    let found = Option.none<EnclosingDeclaration>()
    let block: Block | undefined = file
    while (
      (block = childrenOf(block).find(
        (child) => contains(child, range) && (orEqual || !contains(range, child)),
      )) !== undefined
    ) {
      const { node, startLine, endLine } = block
      // Rust methods are in an `impl` block, which declares no name of its own for the index.
      if (!Object.hasOwn(mapKind, node.type) && node.type !== "impl_item") continue
      const [name, ...others] = nameNodes(node)
      // `const { a, b } = ...` has no name of its own.
      if (name === undefined || others.length > 0) continue
      found = Option.some({ name: text.slice(name.startIndex, name.endIndex), startLine, endLine })
      if (contains(range, block)) break
    }
    return found
  })
}
