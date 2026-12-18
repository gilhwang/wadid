// Resolve raw imports to files in the repo, for one side (base or head) of the change.
// Anything that doesn't resolve to a repo file (stdlib, third-party packages, system headers,
// generated files) is external and produces no edge.

import { containerId, ROOT_SYSTEM } from "../paths.ts";
import type { Lang, RawImport } from "./scan.ts";

export interface Resolved {
  target: string; // node id: "file:<path>", or a directory container id for Go packages
  names?: RawImport["names"];
}

const dirname = (p: string) => {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
};
const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const join = (a: string, b: string) => (a ? `${a}/${b}` : b);

// "a/b/../c/./d" -> "a/c/d"; null if it climbs out of the repo.
function normalize(p: string): string | null {
  const out: string[] = [];
  for (const part of p.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join("/");
}

export const dirId = (dir: string) => (dir === "" ? ROOT_SYSTEM : containerId(dir));

export interface Configs {
  goMods: Map<string, string>; // go.mod path -> contents
  tsconfigs: Map<string, string>; // tsconfig.json / jsconfig.json path -> contents
}

export class Resolver {
  private files: Set<string>;
  private pyRoots: string[];
  private byBase = new Map<string, string[]>(); // C/C++ basename -> paths
  private goDirs = new Map<string, string[]>(); // directory -> the .go files in it
  private goModules: { module: string; dir: string }[] = [];
  private ts: { dir: string; baseUrl: string | null; paths: [string, string[]][] }[] = [];

  constructor(files: Iterable<string>, configs: Configs) {
    this.files = new Set(files);
    const roots = new Set<string>([""]);
    for (const f of this.files) {
      if (f.endsWith("/__init__.py")) {
        const pkg = dirname(f);
        const parent = dirname(pkg);
        if (pkg && !this.files.has(join(parent, "__init__.py"))) roots.add(parent);
      }
      if (f.endsWith(".go")) {
        const d = dirname(f);
        const list = this.goDirs.get(d);
        if (list) list.push(f);
        else this.goDirs.set(d, [f]);
      }
      const b = basename(f);
      if (/\.(h|hh|hpp|hxx|cuh|inl|ipp|c|cc|cpp|cxx|cu)$/i.test(b)) {
        const list = this.byBase.get(b);
        if (list) list.push(f);
        else this.byBase.set(b, [f]);
      }
    }
    // Shallow roots first, so "torch" resolves to torch/ rather than some nested package.
    this.pyRoots = [...roots].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));

    for (const [path, text] of configs.goMods) {
      const m = text.match(/^\s*module\s+(\S+)/m);
      if (m) this.goModules.push({ module: m[1]!.replace(/"/g, ""), dir: dirname(path) });
    }
    this.goModules.sort((a, b) => b.module.length - a.module.length);

    for (const [path, text] of configs.tsconfigs) {
      try {
        const json = JSON.parse(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"\\])\/\/[^\n]*/g, "$1").replace(/,(\s*[}\]])/g, "$1"));
        const co = json?.compilerOptions ?? {};
        const dir = dirname(path);
        const baseUrl = typeof co.baseUrl === "string" ? normalize(join(dir, co.baseUrl)) : null;
        const paths = Object.entries((co.paths ?? {}) as Record<string, string[]>);
        if (baseUrl !== null || paths.length) this.ts.push({ dir, baseUrl, paths });
      } catch {
        // not valid JSON even after stripping comments: ignore
      }
    }
    this.ts.sort((a, b) => b.dir.length - a.dir.length);
  }

  has(path: string) {
    return this.files.has(path);
  }

  resolve(lang: Lang, from: string, imp: RawImport): Resolved[] {
    switch (lang) {
      case "python":
        return this.python(from, imp);
      case "typescript":
      case "tsx":
      case "javascript":
        return this.js(from, imp);
      case "go":
        return this.go(imp);
      case "cpp":
        return this.cpp(from, imp);
    }
  }

  // ---------- Python ----------

  private pyModule(dotted: string, roots: string[]): string | null {
    const rel = dotted.replace(/\./g, "/");
    for (const root of roots) {
      const base = join(root, rel);
      for (const cand of [`${base}.py`, `${base}/__init__.py`, `${base}.pyi`, `${base}/__init__.pyi`]) {
        if (this.files.has(cand)) return cand;
      }
    }
    return null;
  }

  private python(from: string, imp: RawImport): Resolved[] {
    let roots: string[];
    let mod = imp.spec;
    if (imp.level) {
      // from ..pkg import x: climb (level - 1) directories above the importing file's package.
      let dir = dirname(from);
      for (let i = 1; i < imp.level; i++) {
        if (!dir) return [];
        dir = dirname(dir);
      }
      roots = [dir];
    } else {
      // Absolute: the package roots, then the importing file's own directory (script-style imports).
      roots = [...this.pyRoots, dirname(from)];
    }
    const out: Resolved[] = [];
    const rest: NonNullable<RawImport["names"]> = [];
    if (imp.names) {
      // from pkg import sub: "sub" can be a submodule (its own file) or a name defined in pkg.
      for (const b of imp.names) {
        const sub = b.remote !== "*" && this.pyModule(mod ? `${mod}.${b.remote}` : b.remote, roots);
        if (sub) out.push({ target: `file:${sub}`, names: [{ local: b.local, remote: "*module*" }] });
        else rest.push(b);
      }
      if (!rest.length) return out;
    }
    if (!mod) {
      // from . import name (not a submodule): the package's __init__.py
      const init = join(roots[0]!, "__init__.py");
      if (this.files.has(init)) out.push({ target: `file:${init}`, names: rest });
      return out;
    }
    const target = this.pyModule(mod, roots);
    if (target) out.push({ target: `file:${target}`, names: imp.names ? rest : undefined });
    return out;
  }

  // ---------- TypeScript / JavaScript ----------

  private static JS_EXT = [".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

  private jsFile(base: string): string | null {
    if (this.files.has(base) && /\.[cm]?[jt]sx?$/.test(base)) return base;
    // ESM TypeScript writes "./x.js" for ./x.ts
    const swapped = base.match(/^(.*)\.([cm]?)js(x?)$/);
    if (swapped) {
      for (const c of [`${swapped[1]}.${swapped[2]}ts${swapped[3]}`, `${swapped[1]}.tsx`, `${swapped[1]}.d.ts`]) if (this.files.has(c)) return c;
    }
    for (const ext of Resolver.JS_EXT) if (this.files.has(base + ext)) return base + ext;
    for (const ext of Resolver.JS_EXT) if (this.files.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
    return null;
  }

  private js(from: string, imp: RawImport): Resolved[] {
    const spec = imp.spec;
    const hit = (p: string | null) => (p ? [{ target: `file:${p}`, names: imp.names }] : []);
    if (spec.startsWith(".")) {
      const base = normalize(join(dirname(from), spec));
      return base === null ? [] : hit(this.jsFile(base));
    }
    // tsconfig "paths" and "baseUrl" of the nearest config that has them.
    const cfg = this.ts.find((c) => c.dir === "" || from.startsWith(c.dir + "/"));
    if (!cfg) return [];
    const root = cfg.baseUrl ?? cfg.dir;
    for (const [pattern, targets] of cfg.paths) {
      const star = pattern.indexOf("*");
      const match =
        star < 0 ? (spec === pattern ? "" : null) : spec.startsWith(pattern.slice(0, star)) && spec.endsWith(pattern.slice(star + 1)) ? spec.slice(star, spec.length - (pattern.length - star - 1)) : null;
      if (match === null) continue;
      for (const t of targets) {
        const p = normalize(join(root, t.replace("*", match)));
        const f = p === null ? null : this.jsFile(p);
        if (f) return hit(f);
      }
    }
    if (cfg.baseUrl !== null) {
      const p = normalize(join(cfg.baseUrl, spec));
      if (p !== null) return hit(this.jsFile(p));
    }
    return [];
  }

  // ---------- Go: an import names a package (a directory), so the edge goes to the directory ----------

  private go(imp: RawImport): Resolved[] {
    for (const { module, dir } of this.goModules) {
      if (imp.spec !== module && !imp.spec.startsWith(module + "/")) continue;
      const pkgDir = normalize(join(dir, imp.spec.slice(module.length + 1)));
      if (pkgDir !== null && this.goDirs.has(pkgDir)) return [{ target: dirId(pkgDir) }];
      return [];
    }
    return [];
  }

  // ---------- C / C++ ----------

  private cpp(from: string, imp: RawImport): Resolved[] {
    const spec = imp.spec;
    const local = normalize(join(dirname(from), spec));
    if (!imp.system && local !== null && this.files.has(local)) return [{ target: `file:${local}` }];
    if (spec.startsWith(".")) return [];
    if (this.files.has(spec)) return [{ target: `file:${spec}` }];
    if (local !== null && this.files.has(local)) return [{ target: `file:${local}` }];
    // Single-name includes (<vector>, "config.h") only resolve next to the includer or at the root:
    // matching them anywhere would wire system headers to random repo files.
    if (!spec.includes("/")) return [];
    // Otherwise the include path is unknown, so match by suffix and prefer the closest candidate.
    const cands = (this.byBase.get(basename(spec)) ?? []).filter((p) => p.endsWith("/" + spec));
    if (!cands.length) return [];
    const shared = (p: string) => {
      let i = 0;
      while (i < p.length && i < from.length && p[i] === from[i]) i++;
      return i;
    };
    cands.sort((a, b) => shared(b) - shared(a) || a.length - b.length || a.localeCompare(b));
    return [{ target: `file:${cands[0]}` }];
  }

  // C/C++ headers are usually defined in a source file with the same stem next to them.
  pairedSources(header: string): string[] {
    const m = header.match(/^(.*)\.(h|hh|hpp|hxx|cuh)$/i);
    if (!m) return [];
    return ["cpp", "cc", "cxx", "c", "cu", "mm"].map((e) => `${m[1]}.${e}`).filter((p) => this.files.has(p));
  }

  goPackageFiles(dirIdOrPath: string): string[] {
    const dir = dirIdOrPath === ROOT_SYSTEM ? "" : dirIdOrPath.replace(/^(sys|mod):/, "");
    return this.goDirs.get(dir) ?? [];
  }
}
