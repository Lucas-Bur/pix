import type { IdentifierKind } from "../../domain/identifier.js"

/** Maps C# tree-sitter declaration nodes to language-agnostic identifier kinds. */
export const cSharpMapKind: Record<string, IdentifierKind> = {
  method_declaration: "function",
  constructor_declaration: "function",
  local_function_statement: "function",
  class_declaration: "type",
  interface_declaration: "type",
  struct_declaration: "type",
  record_declaration: "type",
  enum_declaration: "type",
  delegate_declaration: "type",
  property_declaration: "value",
  event_declaration: "value",
  variable_declarator: "value",
  enum_member_declaration: "value",
}
