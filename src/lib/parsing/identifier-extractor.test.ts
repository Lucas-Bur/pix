import { describe, expect, it } from "@effect/vitest"
import Kotlin from "@tree-sitter-grammars/tree-sitter-kotlin"
import Parser from "tree-sitter"
import C from "tree-sitter-c"
import CSharp from "tree-sitter-c-sharp"
import Cpp from "tree-sitter-cpp"
import Go from "tree-sitter-go"
import Java from "tree-sitter-java"
import Python from "tree-sitter-python"
import TypeScript from "tree-sitter-typescript"

import { cSharpMapKind } from "./c-sharp.js"
import { cMapKind, cppMapKind } from "./c.js"
import { goMapKind } from "./go.js"
import { extractIdentifiers as extractFromChunks } from "./identifier-extractor.js"
import { javaMapKind } from "./java.js"
import { kotlinMapKind } from "./kotlin.js"
import { pythonMapKind } from "./python.js"
import { typescriptMapKind } from "./typescript.js"

const setupParser = (): Parser => {
  const parser = new Parser()
  parser.setLanguage(TypeScript.typescript)
  return parser
}

const setupPythonParser = (): Parser => {
  const parser = new Parser()
  parser.setLanguage(Python)
  return parser
}

const setupJavaParser = (): Parser => {
  const parser = new Parser()
  parser.setLanguage(Java)
  return parser
}

const setupKotlinParser = (): Parser => {
  const parser = new Parser()
  parser.setLanguage(Kotlin)
  return parser
}

/** Extract from a file that is a single chunk. */
const extractIdentifiers = (
  parser: Parser,
  mapKind: Parameters<typeof extractFromChunks>[1],
  text: string,
) => extractFromChunks(parser, mapKind, text, [{ startOffset: 0, endOffset: text.length }])

/** Names per chunk of a file that is cut in front of each given text. */
const namesPerChunk = (
  parser: Parser,
  mapKind: Parameters<typeof extractFromChunks>[1],
  text: string,
  cutBefore: readonly string[],
) => {
  const cuts = [0, ...cutBefore.map((part) => text.indexOf(part)), text.length]
  const chunks = cuts.slice(1).map((endOffset, index) => ({ startOffset: cuts[index]!, endOffset }))
  const names: string[][] = chunks.map(() => [])
  for (const { name, chunkIndex } of extractFromChunks(parser, mapKind, text, chunks))
    names[chunkIndex]!.push(name)
  return names
}

describe("extractIdentifiers", () => {
  it("extracts a top-level function declaration", () => {
    const parser = setupParser()
    const result = extractIdentifiers(parser, typescriptMapKind, "function foo() {}")
    expect(result).toEqual([{ name: "foo", kind: "function", chunkIndex: 0 }])
  })

  it("extracts a top-level class declaration", () => {
    const parser = setupParser()
    const result = extractIdentifiers(parser, typescriptMapKind, "class MyClass {}")
    expect(result).toEqual([{ name: "MyClass", kind: "type", chunkIndex: 0 }])
  })

  it("captures an arrow function via the surrounding variable_declarator", () => {
    const parser = setupParser()
    const result = extractIdentifiers(parser, typescriptMapKind, "const foo = () => 1")
    // `foo` is the name of the binding; the arrow function itself is anonymous
    // and is intentionally not in the mapKind table.
    expect(result).toEqual([{ name: "foo", kind: "value", chunkIndex: 0 }])
  })

  it("recurses into nested function declarations", () => {
    const parser = setupParser()
    const result = extractIdentifiers(
      parser,
      typescriptMapKind,
      "function outer() { function inner() {} }",
    )
    expect(result).toEqual([
      { name: "outer", kind: "function", chunkIndex: 0 },
      { name: "inner", kind: "function", chunkIndex: 0 },
    ])
  })

  it("returns an empty array when no identifiable constructs are present", () => {
    const parser = setupParser()
    const result = extractIdentifiers(parser, typescriptMapKind, "42")
    expect(result).toEqual([])
  })

  it("extracts method definitions inside a class", () => {
    const parser = setupParser()
    const result = extractIdentifiers(parser, typescriptMapKind, "class A { greet() {} }")
    expect(result).toEqual([
      { name: "A", kind: "type", chunkIndex: 0 },
      { name: "greet", kind: "function", chunkIndex: 0 },
    ])
  })

  it("extracts identifiers from large sources through the tree-sitter input callback", () => {
    const source = Array.from(
      { length: 1_200 },
      (_, index) => `def function${index}():\n    return ${index}`,
    ).join("\n")
    const result = extractIdentifiers(setupPythonParser(), pythonMapKind, source)

    expect(result).toHaveLength(1_200)
    expect(result[result.length - 1]).toEqual({
      name: "function1199",
      kind: "function",
      chunkIndex: 0,
    })
  })

  it("keeps identifier extraction aligned for large non-ASCII sources", () => {
    const smile = String.fromCodePoint(0x1f600)
    const source = Array.from(
      { length: 1_500 },
      (_, index) => `const value${index} = "${smile}"`,
    ).join("\n")
    const result = extractIdentifiers(setupParser(), typescriptMapKind, source)

    expect(result).toHaveLength(1_500)
    expect(result[result.length - 1]).toEqual({
      name: "value1499",
      kind: "value",
      chunkIndex: 0,
    })
  })

  it("extracts individual bound names from object destructuring", () => {
    const parser = setupParser()
    const result = extractIdentifiers(parser, typescriptMapKind, "const { foo, bar: baz } = obj")
    // `foo` is a shorthand property identifier, `bar: baz` is a pair (value=baz).
    expect(result).toEqual([
      { name: "foo", kind: "value", chunkIndex: 0 },
      { name: "baz", kind: "value", chunkIndex: 0 },
    ])
  })

  it("extracts individual bound names from array destructuring", () => {
    const parser = setupParser()
    const result = extractIdentifiers(parser, typescriptMapKind, "const [first, second] = arr")
    expect(result).toEqual([
      { name: "first", kind: "value", chunkIndex: 0 },
      { name: "second", kind: "value", chunkIndex: 0 },
    ])
  })

  it("extracts a Java class with a field, a constructor, and a method", () => {
    const parser = setupJavaParser()
    const source = "class Foo { private int count; Foo() {} int getCount() { return count; } }"
    const result = extractIdentifiers(parser, javaMapKind, source)
    expect(result).toEqual([
      { name: "Foo", kind: "type", chunkIndex: 0 },
      { name: "count", kind: "value", chunkIndex: 0 },
      { name: "Foo", kind: "function", chunkIndex: 0 },
      { name: "getCount", kind: "function", chunkIndex: 0 },
    ])
  })

  it("extracts Java enum constants", () => {
    const parser = setupJavaParser()
    const result = extractIdentifiers(parser, javaMapKind, "enum Color { RED, GREEN }")
    expect(result).toEqual([
      { name: "Color", kind: "type", chunkIndex: 0 },
      { name: "RED", kind: "value", chunkIndex: 0 },
      { name: "GREEN", kind: "value", chunkIndex: 0 },
    ])
  })

  it("extracts a Kotlin class with a property and a function", () => {
    const parser = setupKotlinParser()
    const source =
      'class Foo {\n  val name: String = "x"\n  fun greet(): String {\n    return name\n  }\n}'
    const result = extractIdentifiers(parser, kotlinMapKind, source)
    expect(result).toEqual([
      { name: "Foo", kind: "type", chunkIndex: 0 },
      { name: "name", kind: "value", chunkIndex: 0 },
      { name: "greet", kind: "function", chunkIndex: 0 },
    ])
  })

  it("collapses Kotlin interfaces and enum classes into class_declaration as type", () => {
    const parser = setupKotlinParser()
    const result = extractIdentifiers(
      parser,
      kotlinMapKind,
      "interface Greeter {\n  fun greet(): String\n}",
    )
    expect(result).toEqual([
      { name: "Greeter", kind: "type", chunkIndex: 0 },
      { name: "greet", kind: "function", chunkIndex: 0 },
    ])
  })

  it("extracts individual bound names from Kotlin destructuring declarations", () => {
    const parser = setupKotlinParser()
    const result = extractIdentifiers(parser, kotlinMapKind, "val (a, b) = Pair(1, 2)")
    expect(result).toEqual([
      { name: "a", kind: "value", chunkIndex: 0 },
      { name: "b", kind: "value", chunkIndex: 0 },
    ])
  })

  it("extracts Go types, methods, functions, and constants", () => {
    const parser = new Parser()
    parser.setLanguage(Go)
    const source = `package shop

const MaxItems, MinItems = 10, 1

type Cart struct { items []string }

type Store interface { Load(id string) Cart }

func (c *Cart) Add(item string) {}

func NewCart() *Cart { return &Cart{} }`
    expect(extractIdentifiers(parser, goMapKind, source)).toEqual([
      { name: "MaxItems", kind: "value", chunkIndex: 0 },
      { name: "MinItems", kind: "value", chunkIndex: 0 },
      { name: "Cart", kind: "type", chunkIndex: 0 },
      { name: "Store", kind: "type", chunkIndex: 0 },
      { name: "Load", kind: "function", chunkIndex: 0 },
      { name: "Add", kind: "function", chunkIndex: 0 },
      { name: "NewCart", kind: "function", chunkIndex: 0 },
    ])
  })

  it("extracts C names from pointers, parameters, and prototypes, but not from uses of a type", () => {
    const parser = new Parser()
    parser.setLanguage(C)
    const source = `#define MAX(a, b) ((a) > (b) ? (a) : (b))
struct queue { struct node *head; };
typedef void (*close_cb)(int status);
int queue_push(struct queue *q, int value);
static struct node *find(struct queue *q) { return q->head; }
enum mode { RUN_ONCE = 1 };`
    expect(extractIdentifiers(parser, cMapKind, source)).toEqual([
      { name: "MAX", kind: "function", chunkIndex: 0 },
      { name: "queue", kind: "type", chunkIndex: 0 },
      { name: "head", kind: "value", chunkIndex: 0 },
      { name: "close_cb", kind: "type", chunkIndex: 0 },
      { name: "queue_push", kind: "value", chunkIndex: 0 },
      { name: "find", kind: "function", chunkIndex: 0 },
      { name: "mode", kind: "type", chunkIndex: 0 },
      { name: "RUN_ONCE", kind: "value", chunkIndex: 0 },
    ])
  })

  it("extracts C++ classes, members, and definitions outside of their class", () => {
    const parser = new Parser()
    parser.setLanguage(Cpp)
    const source = `namespace db {
class Table;
class Reader : public Table {
 public:
  ~Reader();
  virtual const Slice& Get(const Key& key) const = 0;
};
}
const Slice& db::Reader::Get(const Key& key) const { return empty; }
using Callback = std::function<void()>;
template <class T> T* Clone(T* value) { return value; }`
    expect(extractIdentifiers(parser, cppMapKind, source).map(({ name }) => name)).toEqual([
      "Reader",
      "~Reader",
      "Get",
      "Get",
      "Callback",
      "Clone",
    ])
  })

  it("extracts C# types, members, and local functions", () => {
    const parser = new Parser()
    parser.setLanguage(CSharp)
    const source = `namespace Shop;
public record Item(int Id);
public class Cart(IStore store) : ICart {
  private readonly int _limit = 10;
  public string Name { get; set; }
  public Cart() {}
  public async Task<int> AddAsync(Item item) { int Next() { return 1; } return Next(); }
}
enum State { Open, Paid }`
    expect(extractIdentifiers(parser, cSharpMapKind, source).map(({ name }) => name)).toEqual([
      "Item",
      "Cart",
      "_limit",
      "Name",
      "Cart",
      "AddAsync",
      "Next",
      "State",
      "Open",
      "Paid",
    ])
  })

  it("finds members in a chunk that is not valid code on its own", () => {
    const typescript = "class Cart {\n  add() {}\n  get(id: string) {}\n  static async all() {}\n}"
    expect(namesPerChunk(setupParser(), typescriptMapKind, typescript, ["get", "static"])).toEqual([
      ["Cart", "add"],
      ["get"],
      ["all"],
    ])

    const parser = new Parser()
    parser.setLanguage(Go)
    const go = "package shop\n\ntype Store interface {\n\tLoad() Cart\n\tSave(cart Cart)\n}"
    expect(namesPerChunk(parser, goMapKind, go, ["Save"])).toEqual([["Store", "Load"], ["Save"]])
  })

  it("assigns a name to the chunk that contains it, not to the start of its declaration", () => {
    const source = "@decorate({ a: 1 })\nexport default class Cart {}"
    expect(namesPerChunk(setupParser(), typescriptMapKind, source, ["Cart"])).toEqual([
      [],
      ["Cart"],
    ])
  })

  it("assigns names after non-ASCII text to the right chunk", () => {
    const smile = String.fromCodePoint(0x1f600)
    const source = `const \u00e4rger = "${smile}\u20ac\u00fc"\nconst first = "${smile}"; const second = 2`
    const cuts = ["const first", "second"]
    expect(namesPerChunk(setupParser(), typescriptMapKind, source, cuts)).toEqual([
      ["\u00e4rger"],
      ["first"],
      ["second"],
    ])
  })

  it("lists a name for every overlapping chunk and leaves out names outside all chunks", () => {
    const source = "const a = 1\nconst b = 2\nconst c = 3\n"
    const chunks = [
      { startOffset: 0, endOffset: 24 },
      { startOffset: 12, endOffset: 24 },
    ]
    expect(extractFromChunks(setupParser(), typescriptMapKind, source, chunks)).toEqual([
      { name: "a", kind: "value", chunkIndex: 0 },
      { name: "b", kind: "value", chunkIndex: 0 },
      { name: "b", kind: "value", chunkIndex: 1 },
    ])
  })

  it("parses the chunks as well when the whole file has no structure", () => {
    const broken = "yield* f(a, (c) => {\n  for (let i = 0; i < n; i++) {\n    yield* (b(d).pipe(\n"
    const source = `${broken}export const last = 1\n`
    const whole = extractIdentifiers(setupParser(), typescriptMapKind, source)
    expect(whole.map(({ name }) => name)).not.toContain("last")
    expect(namesPerChunk(setupParser(), typescriptMapKind, source, ["export"])[1]).toEqual(["last"])
  })

  it("handles deeply nested source", () => {
    const source = `const total = ${"1 + ".repeat(20_000)}1\nconst last = 1`
    expect(extractIdentifiers(setupParser(), typescriptMapKind, source)).toHaveLength(2)
  })
})
