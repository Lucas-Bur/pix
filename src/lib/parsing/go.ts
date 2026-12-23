import type { IdentifierKind } from "../../domain/identifier.js"

/** Maps Go tree-sitter declaration nodes to language-agnostic identifier kinds. */
export const goMapKind: Record<string, IdentifierKind> = {
  function_declaration: "function",
  method_declaration: "function",
  method_elem: "function",
  type_spec: "type",
  type_alias: "type",
  const_spec: "value",
  var_spec: "value",
}
