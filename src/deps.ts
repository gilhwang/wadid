// Stages 3–5 for dependencies and symbols (M2 + M3):
//   - import-scan every source file on both sides, resolve imports to files, diff the edge sets;
//   - fully parse the changed files and their direct neighbors with tree-sitter, map diff hunks onto
//     symbols, and resolve calls heuristically into symbol-to-symbol edges (D4);
//   - diff the call edges the same way.
// Unchanged files share their blob between the two sides, so every blob is scanned or parsed once.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capHunks, parseUnifiedDiff, type FileDiff } from "./diff.ts";
import { diffText, fetchBlobs, readBlobs } from "./git.ts";
import { dirId, Resolver, type Configs } from "./lang/resolve.ts";
import { langOf, scanImports, type Binding, type Lang, type RawImport } from "./lang/scan.ts";
import { extractSymbols, type Sym } from "./lang/symbols.ts";
import { tagsFor } from "./tags.ts";
import type { EdgeStatus, FileChange, GraphEdge, GraphNode, Graph } from "./types.ts";

export interface DepsInput {
  dir: string; // cached repo
  base: string;
  head: string;
  baseBlobs: Map<string, string>; // path -> blob oid
  headBlobs: Map<string, string>;
  changes: FileChange[];
  log?: (msg: string) => void;
}

export interface DepsResult {
  edges: GraphEdge[];
  symbols: GraphNode[];
  hunks: NonNullable<Graph["hunks"]>;
  stats: {
    edges: { added: number; removed: number; total: number };
    calls: { added: number; removed: number; total: number };
    languages: Record<string, number>;
  };
}

const MAX_PARSED_NEIGHBORS = 400; // neighbor files fully parsed for symbols and calls
const MAX_CANDIDATES = 3; // a call name matching more definitions than this is dropped as noise

const CONFIG = /(^|\/)(go\.mod|tsconfig(\.[\w-]+)?\.json|jsconfig\.json)$/;
const dirname = (p: string) => {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
};

type Side = "base" | "head";

interface FileImports {
  targets: string[]; // resolved node ids
  bindings: Map<string, { target: string; remote: string }>; // local name -> where it came from
}

export async function analyzeDeps(input: DepsInput): Promise<DepsResult> {
  const { dir, base, head, baseBlobs, headBlobs, changes } = input;
  const log = input.log ?? (() => {});

  // Renames: base paths are reported under their head path, so an edge that only moved with its
  // file doesn't show up as removed + added.
  const oldToNew = new Map<string, string>();
  for (const c of changes) if (c.renamedFrom) oldToNew.set(c.renamedFrom, c.path);
  const toHead = (p: string) => oldToNew.get(p) ?? p;
  const toHeadId = (id: string) => (id.startsWith("file:") ? `file:${toHead(id.slice(5))}` : id);
  const blobs: Record<Side, Map<string, string>> = { base: baseBlobs, head: headBlobs };

  // ---------- 1. fetch and import-scan every source blob ----------

  const sources: Record<Side, [string, Lang][]> = { base: [], head: [] };
  const wanted = new Set<string>();
  for (const side of ["base", "head"] as Side[]) {
    for (const [path, oid] of blobs[side]) {
      const lang = langOf(path);
      if (lang) {
        sources[side].push([path, lang]);
        wanted.add(oid);
      } else if (CONFIG.test(path)) wanted.add(oid);
    }
  }
  const fetched = fetchBlobs(dir, [base, head], wanted);
  if (fetched) log(`Fetched ${fetched.toLocaleString("en-US")} source blobs`);

  const cacheFile = join(dir, "wadid-imports-v1.json");
  let cache: Record<string, RawImport[] | null> = {};
  try {
    if (existsSync(cacheFile)) cache = JSON.parse(readFileSync(cacheFile, "utf8"));
  } catch {
    cache = {};
  }
  const toScan = new Map<string, Lang>();
  for (const side of ["base", "head"] as Side[]) {
    for (const [path, lang] of sources[side]) {
      const oid = blobs[side].get(path)!;
      if (!(oid in cache)) toScan.set(oid, lang);
    }
  }
  if (toScan.size) {
    log(`Scanning imports in ${toScan.size.toLocaleString("en-US")} files…`);
    const texts = await readBlobs(dir, [...toScan.keys()]);
    for (const [oid, lang] of toScan) {
      const text = texts.get(oid);
      cache[oid] = text == null ? null : scanImports(lang, text);
    }
    try {
      writeFileSync(cacheFile, JSON.stringify(cache));
    } catch {
      // the cache is an optimization only
    }
  }

  // ---------- 2. resolve imports into file-level edges, per side ----------

  const configOids = new Map<string, string>();
  for (const side of ["base", "head"] as Side[]) for (const [p, oid] of blobs[side]) if (CONFIG.test(p)) configOids.set(oid, p);
  const configTexts = await readBlobs(dir, [...configOids.keys()]);
  const configsFor = (side: Side): Configs => {
    const goMods = new Map<string, string>();
    const tsconfigs = new Map<string, string>();
    for (const [p, oid] of blobs[side]) {
      if (!CONFIG.test(p)) continue;
      const text = configTexts.get(oid);
      if (text == null) continue;
      (p.endsWith("go.mod") ? goMods : tsconfigs).set(p, text);
    }
    return { goMods, tsconfigs };
  };

  const resolvers: Record<Side, Resolver> = {
    base: new Resolver(baseBlobs.keys(), configsFor("base")),
    head: new Resolver(headBlobs.keys(), configsFor("head")),
  };
  const imports: Record<Side, Map<string, FileImports>> = { base: new Map(), head: new Map() };
  const edgeSets: Record<Side, Map<string, number>> = { base: new Map(), head: new Map() };
  const languages: Record<string, number> = {};

  for (const side of ["base", "head"] as Side[]) {
    const resolver = resolvers[side];
    for (const [path, lang] of sources[side]) {
      if (side === "head") languages[lang === "tsx" ? "typescript" : lang] = (languages[lang === "tsx" ? "typescript" : lang] ?? 0) + 1;
      const raw = cache[blobs[side].get(path)!];
      if (!raw) continue;
      const fi: FileImports = { targets: [], bindings: new Map() };
      const from = `file:${side === "base" ? toHead(path) : path}`;
      for (const imp of raw) {
        for (const r of resolver.resolve(lang, path, imp)) {
          const to = side === "base" ? toHeadId(r.target) : r.target;
          if (to === from) continue;
          fi.targets.push(r.target); // side-local id, for call resolution
          const key = `${from}\0${to}`;
          edgeSets[side].set(key, (edgeSets[side].get(key) ?? 0) + 1);
          for (const b of r.names ?? []) addBinding(fi, b, r.target);
        }
      }
      imports[side].set(path, fi);
    }
  }

  const importEdges = diffEdges(edgeSets.base, edgeSets.head, "import");
  log(
    `Imports: ${importEdges.length.toLocaleString("en-US")} file dependencies, ` +
      `${importEdges.filter((e) => e.status === "added").length} added, ${importEdges.filter((e) => e.status === "removed").length} removed`,
  );

  // ---------- 3. hunks ----------

  const diffs = parseUnifiedDiff(diffText(dir, base, head));
  const diffByPath = new Map<string, FileDiff>(diffs.map((d) => [d.path, d]));

  // ---------- 4. full parses: changed files + direct neighbors ----------

  const changedPaths = new Set(changes.map((c) => c.path));
  const changedIds = new Set([...changedPaths].map((p) => `file:${p}`));
  const changedGoDirs = new Set([...changedPaths].filter((p) => p.endsWith(".go")).map((p) => dirId(dirname(p))));
  const neighborScore = new Map<string, number>(); // head-normalized path -> edge weight to changed files
  const addNeighbor = (id: string, w: number) => {
    const paths = id.startsWith("file:") ? [id.slice(5)] : resolvers.head.goPackageFiles(id);
    for (const p of paths) if (!changedPaths.has(p)) neighborScore.set(p, (neighborScore.get(p) ?? 0) + w);
  };
  for (const e of importEdges) {
    if (changedIds.has(e.from)) addNeighbor(e.to, e.weight + 1); // importees first: calls go that way
    if (changedIds.has(e.to) || changedGoDirs.has(e.to)) addNeighbor(e.from, e.weight);
  }
  // Calls from a changed C/C++ file land in the sources that define its headers.
  for (const p of [...changedPaths, ...neighborScore.keys()]) {
    for (const src of resolvers.head.pairedSources(p)) if (!changedPaths.has(src)) neighborScore.set(src, (neighborScore.get(src) ?? 0) + 1);
  }
  for (const p of changedPaths) if (p.endsWith(".go")) for (const f of resolvers.head.goPackageFiles(dirId(dirname(p)))) if (!changedPaths.has(f)) neighborScore.set(f, (neighborScore.get(f) ?? 0) + 2);

  const neighbors = [...neighborScore.entries()]
    .filter(([p]) => langOf(p))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_PARSED_NEIGHBORS)
    .map(([p]) => p);

  const newToOld = new Map<string, string>();
  for (const c of changes) if (c.renamedFrom) newToOld.set(c.path, c.renamedFrom);
  // Per side: head-normalized path -> side path to parse.
  const parsePlan: Record<Side, Map<string, string>> = { base: new Map(), head: new Map() };
  for (const p of [...changedPaths, ...neighbors]) {
    if (!langOf(p)) continue;
    if (headBlobs.has(p)) parsePlan.head.set(p, p);
    const old = newToOld.get(p) ?? p;
    if (baseBlobs.has(old)) parsePlan.base.set(p, old);
  }

  const oids = new Set<string>();
  for (const side of ["base", "head"] as Side[]) for (const sp of parsePlan[side].values()) oids.add(blobs[side].get(sp)!);
  log(`Parsing ${oids.size} files for symbols and calls (${neighbors.length} neighbors of changed files)…`);
  const texts = await readBlobs(dir, [...oids]);
  const symCache = new Map<string, Sym[]>();
  const symbols: Record<Side, Map<string, Sym[]>> = { base: new Map(), head: new Map() };
  for (const side of ["base", "head"] as Side[]) {
    for (const [hp, sp] of parsePlan[side]) {
      const oid = blobs[side].get(sp)!;
      let syms = symCache.get(oid);
      if (!syms) {
        const text = texts.get(oid);
        syms = text == null ? [] : await extractSymbols(langOf(sp)!, text).catch(() => []);
        symCache.set(oid, syms);
      }
      symbols[side].set(hp, syms);
    }
  }

  // ---------- 5. calls -> symbol edges, per side ----------

  const symId = (path: string, qual: string) => `sym:${path}#${qual}`;
  const callSets: Record<Side, Map<string, number>> = { base: new Map(), head: new Map() };
  const confidence = new Map<string, "resolved" | "inferred">();
  const referenced = new Set<string>(); // symbol ids used by call edges

  for (const side of ["base", "head"] as Side[]) {
    const resolver = resolvers[side];
    const symsOf = symbols[side];
    const byName = new Map<string, Map<string, Sym[]>>(); // path -> name -> syms
    const index = (hp: string) => {
      let m = byName.get(hp);
      if (!m) {
        m = new Map();
        for (const s of symsOf.get(hp) ?? []) {
          const list = m.get(s.name);
          if (list) list.push(s);
          else m.set(s.name, [s]);
        }
        byName.set(hp, m);
      }
      return m;
    };
    // side-local target id -> head-normalized paths whose symbols are candidates
    const filesOf = (target: string): string[] => {
      if (!target.startsWith("file:")) return resolver.goPackageFiles(target).map(side === "base" ? toHead : (p) => p);
      const p = target.slice(5);
      return [p, ...resolver.pairedSources(p)].map(side === "base" ? toHead : (x) => x);
    };

    for (const [hp, syms] of symsOf) {
      const sp = parsePlan[side].get(hp)!;
      const fi = imports[side].get(sp);
      const own = index(hp);
      const importedFiles = new Set<string>();
      for (const t of fi?.targets ?? []) for (const f of filesOf(t)) if (f !== hp && symsOf.has(f)) importedFiles.add(f);
      if (sp.endsWith(".go")) for (const f of resolver.goPackageFiles(dirId(dirname(sp)))) if (toHead(f) !== hp && symsOf.has(toHead(f))) importedFiles.add(toHead(f));
      for (const p of resolver.pairedSources(sp)) if (symsOf.has(toHead(p))) importedFiles.add(toHead(p));

      for (const caller of syms) {
        for (const c of caller.calls) {
          let found: [string, Sym][] = [];
          let exact = false;
          if (c.self && caller.parent) {
            found = (own.get(c.name) ?? []).filter((s) => s.parent === caller.parent).map((s) => [hp, s]);
            exact = found.length > 0;
          }
          if (!found.length && !c.member) {
            found = (own.get(c.name) ?? []).filter((s) => s.kind !== "method").map((s) => [hp, s]);
            exact = found.length > 0;
            const b = fi?.bindings.get(c.name);
            if (!found.length && b) {
              for (const f of filesOf(b.target)) for (const s of index(f).get(b.remote === "default" ? c.name : b.remote) ?? []) if (s.kind !== "method") found.push([f, s]);
              exact = found.length > 0;
            }
          }
          if (!found.length) {
            exact = false;
            for (const f of importedFiles) for (const s of index(f).get(c.name) ?? []) if (c.member ? s.kind !== "class" : s.kind !== "method") found.push([f, s]);
            if (c.member) for (const s of own.get(c.name) ?? []) if (s.kind === "method") found.push([hp, s]);
          }
          if (found.some(([, s]) => !s.decl)) found = found.filter(([, s]) => !s.decl); // definitions over prototypes
          if (!found.length || found.length > MAX_CANDIDATES) continue;
          const conf = exact && found.length === 1 ? "resolved" : "inferred";
          const from = symId(hp, caller.qual);
          for (const [f, s] of found) {
            if (!changedPaths.has(hp) && !changedPaths.has(f)) continue; // only calls that touch the change
            const to = symId(f, s.qual);
            if (to === from) continue;
            const key = `${from}\0${to}`;
            callSets[side].set(key, (callSets[side].get(key) ?? 0) + 1);
            if (side === "head" || !confidence.has(key)) confidence.set(key, conf);
          }
        }
      }
    }
  }

  const callEdges = diffEdges(callSets.base, callSets.head, "call");
  for (const e of callEdges) {
    e.confidence = confidence.get(`${e.from}\0${e.to}`);
    referenced.add(e.from);
    referenced.add(e.to);
  }

  // ---------- 6. symbol nodes ----------

  const nodes = new Map<string, GraphNode>();
  const count = (set: Set<number> | undefined, lo: number, hi: number) => {
    let n = 0;
    if (set) for (const l of set) if (l >= lo && l <= hi) n++;
    return n;
  };
  const mkNode = (hp: string, s: Sym, status: GraphNode["status"], added: number, deleted: number, lines: [number, number], baseLines?: [number, number]): GraphNode => ({
    id: symId(hp, s.qual),
    kind: "symbol",
    parent: s.parent ? symId(hp, s.parent) : `file:${hp}`,
    label: s.kind === "class" ? s.label : `${s.label}()`,
    path: hp,
    status,
    added,
    deleted,
    tags: tagsFor(hp),
    symbolKind: s.kind,
    lines,
    ...(baseLines ? { baseLines } : {}),
  });

  const allPaths = new Set([...symbols.base.keys(), ...symbols.head.keys()]);
  for (const hp of allPaths) {
    const changed = changedPaths.has(hp);
    const headSyms = new Map((symbols.head.get(hp) ?? []).map((s) => [s.qual, s]));
    const baseSyms = new Map((symbols.base.get(hp) ?? []).map((s) => [s.qual, s]));
    const d = diffByPath.get(hp);
    const keep = (q: string) => changed || referenced.has(symId(hp, q));
    for (const [q, h] of headSyms) {
      if (!keep(q)) continue;
      const b = baseSyms.get(q);
      const added = changed ? count(d?.addedLines, h.start, h.end) : 0;
      if (!b) {
        nodes.set(symId(hp, q), mkNode(hp, h, changed ? "added" : "unchanged", added, 0, [h.start, h.end]));
        continue;
      }
      const deleted = changed ? count(d?.deletedLines, b.start, b.end) : 0;
      const status = added || deleted ? "modified" : "unchanged";
      nodes.set(symId(hp, q), mkNode(hp, h, status, added, deleted, [h.start, h.end], [b.start, b.end]));
    }
    for (const [q, b] of baseSyms) {
      if (headSyms.has(q) || !keep(q)) continue;
      nodes.set(symId(hp, q), mkNode(hp, b, "deleted", 0, changed ? count(d?.deletedLines, b.start, b.end) : 0, [b.start, b.end]));
    }
  }
  // Keep the parents of every kept symbol.
  for (const n of [...nodes.values()]) {
    for (let p = n.parent; p && p.startsWith("sym:") && !nodes.has(p); ) {
      const hp = n.path;
      const q = p.slice(`sym:${hp}#`.length);
      const s = (symbols.head.get(hp) ?? []).find((x) => x.qual === q) ?? (symbols.base.get(hp) ?? []).find((x) => x.qual === q);
      if (!s) break;
      const pn = mkNode(hp, s, "unchanged", 0, 0, [s.start, s.end]);
      nodes.set(p, pn);
      p = pn.parent;
    }
  }
  const edges = [...importEdges, ...callEdges.filter((e) => nodes.has(e.from) && nodes.has(e.to))];
  const cs = callEdges.filter((e) => nodes.has(e.from) && nodes.has(e.to));
  return {
    edges,
    symbols: [...nodes.values()],
    hunks: capHunks(diffs),
    stats: {
      edges: { added: count2(importEdges, "added"), removed: count2(importEdges, "removed"), total: importEdges.length },
      calls: { added: count2(cs, "added"), removed: count2(cs, "removed"), total: cs.length },
      languages,
    },
  };
}

const count2 = (edges: GraphEdge[], s: EdgeStatus) => edges.filter((e) => e.status === s).length;

function addBinding(fi: FileImports, b: Binding, target: string) {
  if (b.remote === "*" || b.remote === "*module*") return;
  fi.bindings.set(b.local, { target, remote: b.remote });
}

function diffEdges(before: Map<string, number>, after: Map<string, number>, kind: GraphEdge["kind"]): GraphEdge[] {
  const out: GraphEdge[] = [];
  for (const [key, w] of after) {
    const [from, to] = key.split("\0") as [string, string];
    out.push({ from, to, kind, status: before.has(key) ? "unchanged" : "added", weight: w });
  }
  for (const [key, w] of before) {
    if (after.has(key)) continue;
    const [from, to] = key.split("\0") as [string, string];
    out.push({ from, to, kind, status: "removed", weight: w });
  }
  return out;
}
