// Import scanning, import resolution and symbol extraction (no network).

import { expect, test } from "bun:test";
import { Resolver } from "../src/lang/resolve.ts";
import { langOf, scanImports } from "../src/lang/scan.ts";
import { extractSymbols } from "../src/lang/symbols.ts";

test("langOf", () => {
  expect(langOf("a/b.py")).toBe("python");
  expect(langOf("x.d.ts")).toBe("typescript");
  expect(langOf("x.tsx")).toBe("tsx");
  expect(langOf("k.cu")).toBe("cpp");
  expect(langOf("Makefile")).toBeNull();
  expect(langOf("dir.py/README")).toBeNull();
});

test("scan Python: absolute, relative, aliased and parenthesized imports; docstrings ignored", () => {
  const src = `"""
import fake_in_docstring
"""
import os, torch._inductor.config as cfg
from . import sibling
from ..pkg.mod import (
    a,
    b as c,  # comment
)
from x import *
def f():
    import lazy_mod
`;
  expect(scanImports("python", src)).toEqual([
    { spec: "", level: 1, names: [{ remote: "sibling", local: "sibling" }] },
    { spec: "pkg.mod", level: 2, names: [{ remote: "a", local: "a" }, { remote: "b", local: "c" }] },
    { spec: "x", level: undefined, names: [{ remote: "*", local: "*" }] },
    { spec: "os" },
    { spec: "torch._inductor.config" },
    { spec: "lazy_mod" },
  ]);
});

test("scan JS/TS: import, export-from, require, dynamic import; comments ignored", () => {
  const src = `import def, { a, b as c, type T } from "./x";
import * as ns from '../y.js';
import "./side-effect";
// import nope from "./commented";
export { z } from "./z";
const r = require("./r");
const d = await import("./d");`;
  const out = scanImports("typescript", src);
  expect(out.map((i) => i.spec).sort()).toEqual(["../y.js", "./d", "./r", "./side-effect", "./x", "./z"]);
  expect(out.find((i) => i.spec === "./x")!.names).toEqual([
    { remote: "default", local: "def" },
    { remote: "a", local: "a" },
    { remote: "b", local: "c" },
    { remote: "T", local: "T" },
  ]);
  expect(out.find((i) => i.spec === "../y.js")!.names).toEqual([{ remote: "*", local: "ns" }]);
});

test("scan Go and C/C++", () => {
  expect(scanImports("go", `package p\nimport "fmt"\nimport (\n  "ex.com/m/a"\n  b "ex.com/m/b" // c\n)\n`).map((i) => i.spec)).toEqual([
    "fmt",
    "ex.com/m/a",
    "ex.com/m/b",
  ]);
  expect(scanImports("cpp", `#include <vector>\n  #  include "ATen/ATen.h"\n// #include "x.h" is still scanned: harmless\n`)).toEqual([
    { spec: "vector", system: true },
    { spec: "ATen/ATen.h", system: undefined },
  ]);
});

const files = [
  "torch/__init__.py",
  "torch/_inductor/__init__.py",
  "torch/_inductor/decomposition.py",
  "torch/_inductor/utils.py",
  "src/pkg/__init__.py",
  "src/pkg/core.py",
  "test/helper.py",
  "test/test_x.py",
  "web/src/a.ts",
  "web/src/b.ts",
  "web/src/lib/index.tsx",
  "web/tsconfig.json",
  "go/go.mod",
  "go/internal/util/u.go",
  "go/cmd/main.go",
  "aten/src/ATen/ATen.h",
  "aten/src/ATen/native/Matmul.h",
  "aten/src/ATen/native/Matmul.cpp",
  "other/ATen/ATen.h",
  "config.h",
];
const r = new Resolver(files, {
  goMods: new Map([["go/go.mod", "module example.com/m\n\ngo 1.22\n"]]),
  tsconfigs: new Map([["web/tsconfig.json", `{ // comment\n "compilerOptions": { "baseUrl": ".", "paths": { "@lib/*": ["src/lib/*"] }, }\n}`]]),
});
const targets = (lang: Parameters<Resolver["resolve"]>[0], from: string, imp: Parameters<Resolver["resolve"]>[2]) =>
  r.resolve(lang, from, imp).map((x) => x.target);

test("resolve Python: packages, src/ roots, submodules vs names, relative, script dirs", () => {
  expect(targets("python", "test/test_x.py", { spec: "torch._inductor.decomposition" })).toEqual(["file:torch/_inductor/decomposition.py"]);
  expect(targets("python", "test/test_x.py", { spec: "torch" })).toEqual(["file:torch/__init__.py"]);
  expect(targets("python", "a.py", { spec: "pkg.core" })).toEqual(["file:src/pkg/core.py"]); // src/ layout
  // from torch._inductor import decomposition (submodule) + utils_fn (a name in __init__)
  expect(
    targets("python", "test/test_x.py", { spec: "torch._inductor", names: [{ remote: "decomposition", local: "decomposition" }, { remote: "fn", local: "fn" }] }),
  ).toEqual(["file:torch/_inductor/decomposition.py", "file:torch/_inductor/__init__.py"]);
  expect(targets("python", "torch/_inductor/decomposition.py", { spec: "utils", level: 1, names: [{ remote: "x", local: "x" }] })).toEqual([
    "file:torch/_inductor/utils.py",
  ]);
  expect(targets("python", "torch/_inductor/decomposition.py", { spec: "", level: 2, names: [{ remote: "x", local: "x" }] })).toEqual(["file:torch/__init__.py"]);
  expect(targets("python", "test/test_x.py", { spec: "helper" })).toEqual(["file:test/helper.py"]); // next to the script
  expect(targets("python", "test/test_x.py", { spec: "numpy" })).toEqual([]);
});

test("resolve TS/JS: relative with extension swaps and index files, tsconfig paths", () => {
  expect(targets("typescript", "web/src/a.ts", { spec: "./b.js" })).toEqual(["file:web/src/b.ts"]);
  expect(targets("typescript", "web/src/a.ts", { spec: "./lib" })).toEqual(["file:web/src/lib/index.tsx"]);
  expect(targets("typescript", "web/src/a.ts", { spec: "@lib/index" })).toEqual(["file:web/src/lib/index.tsx"]);
  expect(targets("typescript", "web/src/a.ts", { spec: "src/b" })).toEqual(["file:web/src/b.ts"]); // baseUrl
  expect(targets("typescript", "web/src/a.ts", { spec: "react" })).toEqual([]);
});

test("resolve Go: module imports point at the package directory", () => {
  expect(targets("go", "go/cmd/main.go", { spec: "example.com/m/internal/util" })).toEqual(["mod:go/internal/util"]);
  expect(targets("go", "go/cmd/main.go", { spec: "fmt" })).toEqual([]);
  expect(r.goPackageFiles("mod:go/internal/util")).toEqual(["go/internal/util/u.go"]);
});

test("resolve C/C++: next to the includer, then by suffix (closest wins); system names stay external", () => {
  expect(targets("cpp", "aten/src/ATen/native/Matmul.cpp", { spec: "Matmul.h" })).toEqual(["file:aten/src/ATen/native/Matmul.h"]);
  expect(targets("cpp", "aten/src/ATen/native/Matmul.cpp", { spec: "ATen/ATen.h", system: true })).toEqual(["file:aten/src/ATen/ATen.h"]);
  expect(targets("cpp", "other/x.cpp", { spec: "ATen/ATen.h" })).toEqual(["file:other/ATen/ATen.h"]);
  expect(targets("cpp", "aten/src/ATen/native/Matmul.cpp", { spec: "vector", system: true })).toEqual([]);
  expect(targets("cpp", "aten/x.cpp", { spec: "config.h" })).toEqual(["file:config.h"]); // at the root
  expect(r.pairedSources("aten/src/ATen/native/Matmul.h")).toEqual(["aten/src/ATen/native/Matmul.cpp"]);
});

const brief = (syms: Awaited<ReturnType<typeof extractSymbols>>) =>
  syms.map((s) => `${s.kind} ${s.qual} ${s.start}-${s.end}${s.parent ? ` <${s.parent}>` : ""}${s.decl ? " decl" : ""} [${s.calls.map((c) => (c.self ? "self." : c.member ? "." : "") + c.name).join(",")}]`);

test("symbols: Python classes, methods, decorators and calls", async () => {
  const src = `@dec
def top(a):
    helper(a)
    def inner():
        os.path.join()
class A(Base):
    def m(self):
        self.n(); top(1)
    def n(self): pass
`;
  expect(brief(await extractSymbols("python", src))).toEqual([
    "function top 1-5 [helper,.join]",
    "class A 6-9 []",
    "method A.m 7-8 <A> [self.n,top]",
    "method A.n 9-9 <A> []",
  ]);
});

test("symbols: C++ namespaces, overloads, out-of-line methods and header prototypes", async () => {
  const src = `namespace at { namespace native {
Tensor proto(int x);
Tensor mm(const Tensor& a) { helper(1); a.foo(); return at::empty({}); }
Tensor mm(int b) { return mm(b); }
struct S { void f() { this->g(); } void g(); };
void S::g() { f(); }
}}`;
  expect(brief(await extractSymbols("cpp", src))).toEqual([
    "function at::native::proto 2-2 decl []",
    "function at::native::mm 3-3 [helper,.foo,empty]",
    "function at::native::mm~2 4-4 [mm]",
    "class at::native::S 5-5 []",
    "method at::native::S::f 5-5 <at::native::S> [self.g]",
    "method at::native::S::g 6-6 <at::native::S> [f]",
  ]);
});

test("symbols: C++ functions returning a reference, with preprocessor lines and macros inside", async () => {
  const src = `namespace at { namespace native {
Tensor& out_fn(const Tensor& self, Tensor& result) {
#ifndef X
  static int a = 1;
#endif
  #define M(t) \\
  auto v = t;  \\
  use(v);
  M(1);
  return result;
}
const Tensor* ptr_fn() { return nullptr; }
}}`;
  expect(brief(await extractSymbols("cpp", src))).toEqual([
    "function at::native::out_fn 2-11 [M]",
    "function at::native::ptr_fn 12-12 []",
  ]);
});

test("symbols: TypeScript and Go", async () => {
  expect(brief(await extractSymbols("typescript", `export class C { m() { this.n(); f(); } n = () => 1; }\nexport function f() { new C(); }\nconst g = (x: number) => f();`))).toEqual([
    "class C 1-1 []",
    "method C.m 1-1 <C> [self.n,f]",
    "method C.n 1-1 <C> []",
    "function f 2-2 [C]",
    "function g 3-3 [f]",
  ]);
  expect(brief(await extractSymbols("go", `package p\ntype T struct{}\nfunc (t *T) M() { t.N(); F() }\nfunc F() { fmt.Println() }`))).toEqual([
    "class T 2-2 []",
    "method T.M 3-3 <T> [.N,F]",
    "function F 4-4 [.Println]",
  ]);
});
