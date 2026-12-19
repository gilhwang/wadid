// Full tree-sitter parses (PLAN §4.1 stage 3, M3): symbols (classes, functions, methods) with line
// ranges, and the calls made inside each function. Only changed files and their direct neighbors
// get this treatment; everything else is import-scanned (scan.ts).
//
// Call names are recorded as written; resolving them to definitions is heuristic (D4) and happens
// in deps.ts.

import { Language, Parser, type Node } from "web-tree-sitter";
// Embedded into the binary by `bun build --compile` (each import is a file path at runtime).
import runtimeWasm from "../../node_modules/web-tree-sitter/tree-sitter.wasm" with { type: "file" };
import pyWasm from "../../node_modules/tree-sitter-python/tree-sitter-python.wasm" with { type: "file" };
import tsWasm from "../../node_modules/tree-sitter-typescript/tree-sitter-typescript.wasm" with { type: "file" };
import tsxWasm from "../../node_modules/tree-sitter-typescript/tree-sitter-tsx.wasm" with { type: "file" };
import jsWasm from "../../node_modules/tree-sitter-javascript/tree-sitter-javascript.wasm" with { type: "file" };
import goWasm from "../../node_modules/tree-sitter-go/tree-sitter-go.wasm" with { type: "file" };
import cppWasm from "../../node_modules/tree-sitter-cpp/tree-sitter-cpp.wasm" with { type: "file" };
import type { SymbolKind } from "../types.ts";
import type { Lang } from "./scan.ts";

export interface Call {
  name: string; // the called name: foo() -> "foo", obj.foo() -> "foo", ns::foo() -> "foo"
  member: boolean; // called on an object (obj.foo(), self.foo(), ptr->foo())
  self: boolean; // called on self / this / cls
}

export interface Sym {
  name: string; // bare name
  label: string; // display name ("bar", or "Foo::bar" for an out-of-line C++ method)
  qual: string; // qualified name, unique within the file ("Foo.bar", "at::native::foo~2")
  kind: SymbolKind;
  start: number; // 1-based line range
  end: number;
  parent: string | null; // qual of the enclosing class symbol
  calls: Call[];
  decl?: boolean; // C/C++ declaration without a body (kept for headers; definitions win)
}

const WASM: Record<Lang, string> = { python: pyWasm, typescript: tsWasm, tsx: tsxWasm, javascript: jsWasm, go: goWasm, cpp: cppWasm };

let parser: Parser | null = null;
const languages = new Map<Lang, Language>();

async function parserFor(lang: Lang): Promise<Parser> {
  if (!parser) {
    await Parser.init({ wasmBinary: new Uint8Array(await Bun.file(runtimeWasm).arrayBuffer()) } as object);
    parser = new Parser();
  }
  let language = languages.get(lang);
  if (!language) {
    language = await Language.load(new Uint8Array(await Bun.file(WASM[lang]).arrayBuffer()));
    languages.set(lang, language);
  }
  parser.setLanguage(language);
  return parser;
}

interface Ctx {
  scope: string[]; // qualifier parts (classes, namespaces)
  cls: Sym | null; // innermost enclosing class
  fn: Sym | null; // innermost enclosing function: calls are attributed to it
  start?: number; // start row override (Python decorators)
}

const SELF = new Set(["self", "cls", "this"]);

export async function extractSymbols(lang: Lang, src: string): Promise<Sym[]> {
  const p = await parserFor(lang);
  const tree = p.parse(src);
  if (!tree) return [];
  const syms: Sym[] = [];
  const sep = lang === "cpp" ? "::" : ".";

  const make = (node: Node, name: string, kind: SymbolKind, ctx: Ctx, extraQual: string[] = []): Sym => {
    const qual = [...ctx.scope, ...extraQual, name].join(sep);
    const sym: Sym = {
      name,
      label: [...extraQual, name].join(sep),
      qual,
      kind,
      start: (ctx.start ?? node.startPosition.row) + 1,
      end: node.endPosition.row + 1,
      parent: ctx.cls?.qual ?? null,
      calls: [],
    };
    syms.push(sym);
    return sym;
  };

  const call = (ctx: Ctx, name: string | undefined, member: boolean, self: boolean) => {
    if (!ctx.fn || !name) return;
    if (!ctx.fn.calls.some((c) => c.name === name && c.member === member && c.self === self)) ctx.fn.calls.push({ name, member, self });
  };

  const kids = (node: Node, ctx: Ctx) => {
    for (const c of node.namedChildren) if (c) visit(c, ctx);
  };

  const enterClass = (node: Node, name: string | undefined, ctx: Ctx, body: Node | null = node) => {
    if (!name || ctx.fn) return kids(node, ctx); // classes inside functions belong to the function
    const sym = make(node, name, "class", ctx);
    if (body) kids(body, { scope: [...ctx.scope, name], cls: sym, fn: null });
  };

  const enterFunction = (node: Node, name: string | undefined, ctx: Ctx, extraQual: string[] = []) => {
    if (!name || ctx.fn) return kids(node, { ...ctx, start: undefined }); // nested functions belong to the outer one
    const sym = make(node, name, ctx.cls ? "method" : extraQual.length ? "method" : "function", ctx, extraQual);
    kids(node, { scope: [...ctx.scope, ...extraQual, name], cls: ctx.cls, fn: sym });
  };

  const text = (n: Node | null | undefined) => n?.text;

  function visit(node: Node, ctx: Ctx): void {
    const t = node.type;
    if (lang === "python") {
      if (t === "decorated_definition") {
        const def = node.childForFieldName("definition");
        if (def) visit(def, { ...ctx, start: node.startPosition.row });
        return;
      }
      if (t === "class_definition") return enterClass(node, text(node.childForFieldName("name")), ctx, node.childForFieldName("body"));
      if (t === "function_definition") return enterFunction(node, text(node.childForFieldName("name")), ctx);
      if (t === "call") {
        const f = node.childForFieldName("function");
        if (f?.type === "identifier") call(ctx, f.text, false, false);
        else if (f?.type === "attribute") {
          const obj = f.childForFieldName("object");
          call(ctx, text(f.childForFieldName("attribute")), true, obj?.type === "identifier" && SELF.has(obj.text));
        }
      }
    } else if (lang === "go") {
      if (t === "function_declaration") return enterFunction(node, text(node.childForFieldName("name")), ctx);
      if (t === "method_declaration") {
        const recv = node.childForFieldName("receiver");
        const type = recv ? findType(recv, "type_identifier") : null;
        return enterFunction(node, text(node.childForFieldName("name")), ctx, type ? [type.text] : []);
      }
      if (t === "type_spec") {
        const ty = node.childForFieldName("type");
        if (ty?.type === "struct_type" || ty?.type === "interface_type") {
          if (!ctx.fn) make(node, node.childForFieldName("name")?.text ?? "?", "class", ctx);
          return;
        }
      }
      if (t === "call_expression") {
        const f = node.childForFieldName("function");
        if (f?.type === "identifier") call(ctx, f.text, false, false);
        else if (f?.type === "selector_expression") call(ctx, text(f.childForFieldName("field")), true, false);
      }
    } else if (lang === "cpp") {
      if (t === "namespace_definition") {
        const name = text(node.childForFieldName("name"));
        const body = node.childForFieldName("body");
        if (body) kids(body, { ...ctx, scope: name ? [...ctx.scope, ...name.split("::")] : ctx.scope });
        return;
      }
      if (t === "class_specifier" || t === "struct_specifier" || t === "union_specifier") {
        const body = node.childForFieldName("body");
        const nameNode = node.childForFieldName("name");
        if (body && nameNode) return enterClass(node, lastName(nameNode), ctx, body);
      }
      if ((t === "declaration" || t === "field_declaration") && !ctx.fn) {
        // Prototypes: `Tensor foo(const Tensor&);` (a direct function declarator, not a function pointer)
        const d = node.childForFieldName("declarator");
        const fd = d?.type === "function_declarator" ? d : d && /^(pointer|reference)_declarator$/.test(d.type) ? d.namedChildren.find((c) => c?.type === "function_declarator") : null;
        const parts = fd ? cppName(fd.childForFieldName("declarator")) : null;
        if (parts) {
          const name = parts.pop()!;
          make(node, name, ctx.cls || parts.length ? "method" : "function", ctx, parts).decl = true;
          return;
        }
      }
      if (t === "function_definition") {
        const decl = findFunctionDeclarator(node.childForFieldName("declarator"));
        const parts = decl ? cppName(decl.childForFieldName("declarator")) : null;
        if (parts) {
          const name = parts.pop()!;
          return enterFunction(node, name, ctx, parts);
        }
        return kids(node, ctx);
      }
      if (t === "call_expression") {
        const f = node.childForFieldName("function");
        if (f?.type === "identifier") call(ctx, f.text, false, false);
        else if (f?.type === "field_expression") {
          const arg = f.childForFieldName("argument");
          call(ctx, lastName(f.childForFieldName("field")), true, arg?.type === "this");
        } else if (f?.type === "qualified_identifier" || f?.type === "template_function") call(ctx, lastName(f), false, false);
      }
    } else {
      // TypeScript / TSX / JavaScript
      if (t === "class_declaration" || t === "abstract_class_declaration" || t === "class") {
        const name = text(node.childForFieldName("name"));
        if (name) return enterClass(node, name, ctx, node.childForFieldName("body"));
      }
      if (t === "function_declaration" || t === "generator_function_declaration") return enterFunction(node, text(node.childForFieldName("name")), ctx);
      if (t === "method_definition") return enterFunction(node, text(node.childForFieldName("name")), ctx);
      if (t === "variable_declarator" || t === "public_field_definition" || t === "field_definition") {
        const value = node.childForFieldName("value");
        const nameNode = node.childForFieldName("name") ?? node.childForFieldName("property");
        if (value && /^(arrow_function|function_expression|function|generator_function)$/.test(value.type) && nameNode && /identifier$/.test(nameNode.type)) {
          return enterFunction(node, nameNode.text, ctx);
        }
      }
      if (t === "call_expression") {
        const f = node.childForFieldName("function");
        if (f?.type === "identifier") call(ctx, f.text, false, false);
        else if (f?.type === "member_expression") {
          const obj = f.childForFieldName("object");
          call(ctx, text(f.childForFieldName("property")), true, obj?.type === "this");
        }
      }
      if (t === "new_expression") {
        const c = node.childForFieldName("constructor");
        if (c?.type === "identifier") call(ctx, c.text, false, false);
      }
    }
    kids(node, ctx);
  }

  try {
    visit(tree.rootNode, { scope: [], cls: null, fn: null });
  } finally {
    tree.delete();
  }
  // A prototype only stands in for a definition that isn't in the same file.
  const defined = new Set(syms.filter((s) => !s.decl).map((s) => s.qual));
  const declared = new Set<string>();
  const kept = syms.filter((s) => {
    if (!s.decl) return true;
    if (defined.has(s.qual) || declared.has(s.qual)) return false;
    declared.add(s.qual);
    return true;
  });
  syms.length = 0;
  syms.push(...kept);
  // Overloads and redefinitions get unique quals: foo, foo~2, foo~3.
  const seen = new Map<string, number>();
  for (const s of syms) {
    const n = (seen.get(s.qual) ?? 0) + 1;
    seen.set(s.qual, n);
    if (n > 1) s.qual += `~${n}`;
  }
  // Out-of-line methods (C++ `void S::g() {}`, Go `func (t *T) M()`) join their class when the
  // class is defined in the same file.
  const classes = new Set(syms.filter((s) => s.kind === "class").map((s) => s.qual));
  for (const s of syms) {
    if (s.parent || s.kind === "class") continue;
    const owner = s.qual.replace(/~\d+$/, "").split(sep).slice(0, -1).join(sep);
    if (owner && classes.has(owner)) {
      s.parent = owner;
      s.kind = "method";
      s.label = s.name;
    }
  }
  return syms;
}

function findType(node: Node, type: string): Node | null {
  if (node.type === type) return node;
  for (const c of node.namedChildren) {
    const hit = c && findType(c, type);
    if (hit) return hit;
  }
  return null;
}

// C++: the function_declarator inside pointer/reference/attributed declarators.
function findFunctionDeclarator(node: Node | null): Node | null {
  for (let n = node; n; ) {
    if (n.type === "function_declarator") return n;
    // `Tensor& foo()`: tree-sitter-cpp gives reference_declarator no "declarator" field.
    n = n.childForFieldName("declarator") ?? (n.type === "reference_declarator" ? n.namedChildren.at(-1) ?? null : null);
  }
  return null;
}

// C++ declarator name as parts: "at::native::foo" -> ["at", "native", "foo"]. Null for macros etc.
function cppName(node: Node | null): string[] | null {
  if (!node) return null;
  switch (node.type) {
    case "identifier":
    case "field_identifier":
    case "destructor_name":
    case "operator_name":
      return [node.text];
    case "template_function":
      return cppName(node.childForFieldName("name"));
    case "qualified_identifier": {
      const scope = node.childForFieldName("scope");
      const name = cppName(node.childForFieldName("name"));
      if (!name) return null;
      const scopeName = scope ? scope.text.replace(/<.*>$/s, "") : "";
      return scopeName ? [...scopeName.split("::").filter(Boolean), ...name] : name;
    }
    default:
      return null;
  }
}

function lastName(node: Node | null): string | undefined {
  if (!node) return undefined;
  if (node.type === "qualified_identifier") return lastName(node.childForFieldName("name"));
  if (node.type === "template_function" || node.type === "template_type") return lastName(node.childForFieldName("name"));
  return node.text;
}
