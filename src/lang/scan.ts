// Cheap import-only scanning (PLAN §4.1 stage 3): every source file in the repo goes through this,
// so it is lexical, not a full parse. Over all of pytorch it takes about 0.5 s, against about 24 s
// for tree-sitter. Full parses are kept for the files that matter (see symbols.ts).

export type Lang = "python" | "typescript" | "tsx" | "javascript" | "go" | "cpp";

const EXT: Record<string, Lang> = {
  py: "python",
  pyi: "python",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  go: "go",
  c: "cpp",
  h: "cpp",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  cu: "cpp",
  cuh: "cpp",
  ipp: "cpp",
  inl: "cpp",
};

export function langOf(path: string): Lang | null {
  if (path.endsWith(".d.ts")) return "typescript";
  const dot = path.lastIndexOf(".");
  if (dot < 0 || dot < path.lastIndexOf("/")) return null;
  return EXT[path.slice(dot + 1).toLowerCase()] ?? null;
}

// One imported name: `from m import remote as local`, `import { remote as local } from "m"`.
export interface Binding {
  local: string;
  remote: string; // "*" for star imports, "default" for JS default imports
}

export interface RawImport {
  spec: string; // module path as written: "torch._inductor.decomposition", "./util", "ATen/ATen.h"
  level?: number; // python: leading dots of a relative import
  names?: Binding[]; // python "from" imports and JS named/default imports
  system?: boolean; // C/C++ <...> includes
}

// Blank out the contents of comments and strings that can contain import-looking text, keeping
// newlines so the line structure survives.
const blank = (s: string) => s.replace(/[^\n]/g, " ");

function scanPython(src: string): RawImport[] {
  const text = src.replace(/("""|''')[\s\S]*?\1/g, blank).replace(/#[^\n]*/g, "");
  const out: RawImport[] = [];
  const fromRe = /^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|(?:[^\n\\]|\\\n)*)/gm;
  for (const m of text.matchAll(fromRe)) {
    const names: Binding[] = [];
    for (const part of m[3]!.replace(/[()\\]/g, " ").split(",")) {
      const [remote, , local] = part.trim().split(/\s+/);
      if (!remote) continue;
      if (!/^(\*|[A-Za-z_]\w*)$/.test(remote)) continue;
      names.push({ remote, local: local ?? remote });
    }
    out.push({ spec: m[2]!, level: m[1]!.length || undefined, names });
  }
  const importRe = /^[ \t]*import[ \t]+((?:[^\n\\;]|\\\n)+)/gm;
  for (const m of text.matchAll(importRe)) {
    for (const part of m[1]!.replace(/\\\n/g, " ").split(",")) {
      const [mod] = part.trim().split(/\s+/);
      if (mod && /^[A-Za-z_][\w.]*$/.test(mod)) out.push({ spec: mod });
    }
  }
  return out;
}

function scanJs(src: string): RawImport[] {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
  const out: RawImport[] = [];
  const clause = (c: string): Binding[] => {
    const names: Binding[] = [];
    const braces = c.match(/\{([^}]*)\}/);
    const outside = c.replace(/\{[^}]*\}/, "").replace(/\btype\b/g, "");
    for (const part of outside.split(",")) {
      const p = part.trim();
      const star = p.match(/^\*\s+as\s+([\w$]+)$/);
      if (star) names.push({ remote: "*", local: star[1]! });
      else if (/^[\w$]+$/.test(p)) names.push({ remote: "default", local: p });
    }
    for (const part of braces?.[1]?.split(",") ?? []) {
      const [remote, , local] = part.replace(/\btype\s+/, "").trim().split(/\s+/);
      if (remote && /^[\w$]+$/.test(remote)) names.push({ remote, local: local ?? remote });
    }
    return names;
  };
  for (const m of text.matchAll(/\bimport\s+(?:type\s+)?([\w$*{}\s,]+?)\s+from\s*["']([^"'\n]+)["']/g)) {
    out.push({ spec: m[2]!, names: clause(m[1]!) });
  }
  for (const m of text.matchAll(/\bimport\s*["']([^"'\n]+)["']/g)) out.push({ spec: m[1]! });
  for (const m of text.matchAll(/\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*["']([^"'\n]+)["']/g)) {
    out.push({ spec: m[1]! });
  }
  for (const m of text.matchAll(/\b(?:require|import)\s*\(\s*["']([^"'\n]+)["']\s*\)/g)) out.push({ spec: m[1]! });
  return out;
}

function scanGo(src: string): RawImport[] {
  const text = src.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/\/\/[^\n]*/g, "");
  const out: RawImport[] = [];
  for (const m of text.matchAll(/^import\s*(?:([\w.]+)\s+)?"([^"]+)"/gm)) out.push({ spec: m[2]! });
  for (const m of text.matchAll(/^import\s*\(([^)]*)\)/gm)) {
    for (const s of m[1]!.matchAll(/"([^"]+)"/g)) out.push({ spec: s[1]! });
  }
  return out;
}

function scanCpp(src: string): RawImport[] {
  const out: RawImport[] = [];
  for (const m of src.matchAll(/^[ \t]*#[ \t]*include[ \t]*([<"])([^>"\n]+)[>"]/gm)) {
    out.push({ spec: m[2]!.trim(), system: m[1] === "<" || undefined });
  }
  return out;
}

export function scanImports(lang: Lang, src: string): RawImport[] {
  switch (lang) {
    case "python":
      return scanPython(src);
    case "typescript":
    case "tsx":
    case "javascript":
      return scanJs(src);
    case "go":
      return scanGo(src);
    case "cpp":
      return scanCpp(src);
  }
}
