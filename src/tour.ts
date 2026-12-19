// The guided tour: the change told one step at a time, in dependency order, so that new or changed
// definitions (types, helpers, declarations) come before the code that uses them.
//
//   1. Split the change into steps: one per changed function or class (methods of a new class stay
//      with it), one for a file's changes outside any symbol, one per file for files without
//      symbols, tests and docs, and one group for generated and vendored files. A C/C++
//      declaration joins its definition, and overloads join each other.
//   2. Order them: a depth-first walk that emits a step after everything it depends on. Calls are
//      the strong dependencies, then a file's top-level changes before its symbols, then imports
//      between files as weak ones. Cycles are cut where the walk meets them.
//   3. Write the text from the graph alone: what the step is, what it now calls and what calls it,
//      and the first comment in the added code. M4 can put AI text in `ai` on top.
//
// Everything here is deterministic, so step ids and order are stable across runs.

import { changedCount, excerpt, type ExLine } from "./excerpt.ts";
import type { Graph, GraphEdge, GraphNode, Hunk, Status, Tour, TourCode, TourStep, TourStepKind } from "./types.ts";

type Range = [number, number];

const HEADER = /\.(h|hh|hpp|hxx|cuh|inl)$/;
// Files that usually declare what code relies on (schemas, op registries, build files): read first.
const DEFINITION = /\.(ya?ml|json|toml|proto|thrift|fbs|graphql|gql|sql|avsc|xsd)$|(^|\/)(CMakeLists\.txt|Makefile|BUILD(\.bazel)?|WORKSPACE|Dockerfile|go\.mod|package\.json|pyproject\.toml|setup\.py|Cargo\.toml)$/;
const HASH_COMMENTS = /\.(py|pyi|sh|bash|rb|ya?ml|toml|pl|r|cmake)$|(^|\/)(CMakeLists\.txt|Makefile|Dockerfile)$/i;

// Reading order of the step categories, for steps that don't depend on each other.
const enum Cat {
  Definition = 0,
  Code = 1,
  Test = 2,
  Docs = 3,
}

interface Draft {
  id: string;
  kind: TourStepKind;
  status: Status;
  cat: Cat;
  path: string;
  line: number; // sort key within the file
  nodes: string[];
  code: TourCode[];
  syms: GraphNode[]; // the symbols the step is about (several when merged)
  members: GraphNode[]; // symbols folded into it (methods of a new class, symbols of a deleted file)
  file: GraphNode;
  added: number;
  deleted: number;
  strong: Set<Draft>;
  weak: Set<Draft>;
  dependents: number;
  movedFrom?: string; // a function deleted from this file and added under the same name elsewhere
  small?: boolean; // several tiny changes in one file, read as one step
}

const SMALL = 4; // changed lines up to which consecutive symbols in one file share a step
const SMALL_GROUP = 6; // at most this many per shared step

const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const stemOf = (p: string) => p.replace(/\.[^./]+$/, "");
const bareQual = (id: string) => id.slice(id.indexOf("#") + 1).replace(/~\d+$/, "");
const tick = (s: string) => `\`${s.replace(/`/g, "'")}\``;

export function buildTour(g: Graph): Tour {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const changedFiles = g.nodes.filter((n) => n.kind === "file" && n.status !== "unchanged").sort((a, b) => a.path.localeCompare(b.path));
  const symsByFile = new Map<string, GraphNode[]>();
  for (const n of g.nodes) {
    if (n.kind !== "symbol" || n.status === "unchanged") continue;
    const list = symsByFile.get(n.path) ?? [];
    list.push(n);
    symsByFile.set(n.path, list);
  }
  const hunksOf = (path: string): Hunk[] => g.hunks?.[path]?.hunks ?? [];
  const symAncestors = (n: GraphNode) => {
    const out: GraphNode[] = [];
    for (let p = n.parent; p && p.startsWith("sym:"); p = byId.get(p)?.parent ?? null) {
      const a = byId.get(p);
      if (!a) break;
      out.push(a);
    }
    return out;
  };
  // A symbol's range, grown upward over the comments and `template <…>` lines that introduce it.
  const lead = (path: string, side: "base" | "head", r: Range | null | undefined): Range | null => {
    if (!r) return null;
    const re = HASH_COMMENTS.test(path) ? /^\s*#/ : /^\s*(\/\/|\/\*|\*|template\s*<)/;
    let start = r[0];
    for (let l = lineAt(path, side, start - 1); l !== undefined && re.test(l); l = lineAt(path, side, start - 1)) start--;
    return [start, r[1]];
  };
  const headRange = (n: GraphNode): Range | null => (n.status === "deleted" ? null : lead(n.path, "head", n.lines));
  const baseRange = (n: GraphNode): Range | null => lead(n.path, "base", n.status === "deleted" ? n.lines : n.status === "modified" ? n.baseLines : null);
  const countLines = (code: TourCode[]) => {
    let added = 0;
    let deleted = 0;
    for (const c of code) for (const l of excerpt(hunksOf(c.path), c)) l.t === "+" ? added++ : l.t === "-" && deleted++;
    return { added, deleted };
  };

  // ---------- 1. steps ----------

  const drafts: Draft[] = [];
  const noise: GraphNode[] = [];
  const mk = (d: Omit<Draft, "strong" | "weak" | "dependents" | "added" | "deleted"> & { added?: number; deleted?: number }): Draft => {
    // Count what the step shows; when the embedded diff was cut short, fall back to the graph.
    let counted = g.hunks?.[d.path] ? countLines(d.code) : null;
    if (counted && !counted.added && !counted.deleted) counted = null;
    const fallback = d.syms[0] ?? d.file;
    const draft: Draft = {
      ...d,
      added: d.added ?? counted?.added ?? fallback.added,
      deleted: d.deleted ?? counted?.deleted ?? fallback.deleted,
      strong: new Set(),
      weak: new Set(),
      dependents: 0,
    };
    drafts.push(draft);
    return draft;
  };

  for (const f of changedFiles) {
    if (f.tags.includes("generated") || f.tags.includes("vendor")) {
      noise.push(f);
      continue;
    }
    const cat = f.tags.includes("test") ? Cat.Test : f.tags.includes("docs") ? Cat.Docs : DEFINITION.test(f.path) ? Cat.Definition : Cat.Code;
    const syms = (symsByFile.get(f.path) ?? []).sort((a, b) => (a.lines?.[0] ?? 0) - (b.lines?.[0] ?? 0));
    const wholeFile = (members: GraphNode[] = []) =>
      mk({ id: f.id, kind: "file", status: f.status, cat, path: f.path, line: 0, nodes: [f.id, ...members.map((m) => m.id)], code: [{ path: f.path, whole: true }], syms: [], members, file: f });

    // Tests, docs, deleted files and files without symbols are read as one piece.
    if (cat === Cat.Test || cat === Cat.Docs || f.status === "deleted" || !syms.length) {
      wholeFile(syms);
      continue;
    }

    // A symbol inside a new or removed symbol is told with it.
    const isStep = (s: GraphNode) => !symAncestors(s).some((a) => a.status === "added" || a.status === "deleted");
    const steps = syms.filter(isStep);
    const fileDrafts: Draft[] = [];
    for (const s of steps) {
      const inner = steps.filter((o) => o !== s && symAncestors(o).includes(s));
      const code: TourCode = { path: f.path, head: headRange(s), base: baseRange(s) };
      if (inner.length) {
        code.skipHead = inner.map(headRange).filter((r): r is Range => !!r);
        code.skipBase = inner.map(baseRange).filter((r): r is Range => !!r);
        // A changed class whose changes all sit in its changed methods has no step of its own.
        if (g.hunks?.[f.path] && !changedCount(excerpt(hunksOf(f.path), code))) continue;
      }
      const members = syms.filter((o) => o !== s && !isStep(o) && symAncestors(o).includes(s));
      fileDrafts.push(
        mk({ id: s.id, kind: "symbol", status: s.status, cat, path: f.path, line: s.lines?.[0] ?? 0, nodes: [s.id, ...members.map((m) => m.id)], code: [code], syms: [s], members, file: f }),
      );
    }
    // Whatever changed outside every symbol: imports, constants, macros, registrations.
    const rest: TourCode = {
      path: f.path,
      whole: true,
      skipHead: steps.map(headRange).filter((r): r is Range => !!r),
      skipBase: steps.map(baseRange).filter((r): r is Range => !!r),
    };
    // Blank lines alone don't make a step.
    if (excerpt(hunksOf(f.path), rest).some((l) => (l.t === "+" || l.t === "-") && l.text.trim())) {
      mk({ id: `rest:${f.path}`, kind: "rest", status: f.status, cat, path: f.path, line: 0, nodes: [f.id], code: [rest], syms: [], members: [], file: f });
    } else if (!fileDrafts.length) {
      wholeFile();
    }
  }

  const absorb = (into: Draft, o: Draft) => {
    into.code.push(...o.code);
    into.nodes.push(...o.nodes);
    into.syms.push(...o.syms);
    into.members.push(...o.members);
    into.added += o.added;
    into.deleted += o.deleted;
    if (o.status !== into.status) into.status = "modified";
    drafts.splice(drafts.indexOf(o), 1);
  };

  // Merge a C/C++ declaration with its definition, and overloads with each other: same file stem
  // (Matmul.h + Matmul.cpp) and the same qualified name.
  const groups = new Map<string, Draft[]>();
  for (const d of drafts) {
    if (d.kind !== "symbol") continue;
    const key = `${stemOf(d.path)}\0${bareQual(d.id)}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => Number(HEADER.test(b.path)) - Number(HEADER.test(a.path)) || a.path.localeCompare(b.path) || a.line - b.line);
    const [head, ...others] = group as [Draft, ...Draft[]];
    const hasHeader = HEADER.test(head.path);
    const defs = group.filter((d) => !HEADER.test(d.path)).length;
    for (const d of group) {
      d.code[0]!.label = HEADER.test(d.path) ? `Declaration · ${base(d.path)}` : `Definition${defs > 1 ? ` ${group.filter((x) => !HEADER.test(x.path)).indexOf(d) + 1}` : ""} · ${base(d.path)}`;
    }
    if (!hasHeader && defs > 1) for (const d of group) d.code[0]!.label = `Overload ${group.indexOf(d) + 1} · ${base(d.path)}`;
    for (const o of others) absorb(head, o);
    // The step is filed under the definition, where the code lives.
    const def = group.find((d) => !HEADER.test(d.path));
    if (def && def !== head) {
      head.path = def.path;
      head.file = def.file;
      head.line = def.line;
    }
  }

  // A function removed from one file and added under the same name in another has moved: one step,
  // before and after. Only when the name is unambiguous on both sides.
  const single = (d: Draft, st: Status) => d.kind === "symbol" && d.status === st && d.syms.length === 1;
  const key = (d: Draft) => `${d.syms[0]!.symbolKind}\0${d.syms[0]!.label}`;
  for (const del of drafts.filter((d) => single(d, "deleted"))) {
    const adds = drafts.filter((a) => single(a, "added") && a.path !== del.path && key(a) === key(del));
    const dels = drafts.filter((d) => single(d, "deleted") && key(d) === key(del));
    if (adds.length !== 1 || dels.length !== 1) continue;
    const add = adds[0]!;
    del.code[0]!.label = `Before · ${base(del.path)}`;
    add.code[0]!.label = `After · ${base(add.path)}`;
    const after = add.code.splice(0);
    absorb(add, del);
    add.code.push(...after);
    add.movedFrom = del.path;
  }

  // ---------- 2. dependencies and order ----------

  const stepOf = new Map<string, Draft>();
  const byFile = new Map<string, Draft[]>(); // every file a step shows code from
  for (const d of drafts) {
    for (const id of d.nodes) if (!stepOf.has(id) || d.kind !== "rest") stepOf.set(id, d);
    // A moved function's old file doesn't tie it to that file's importers.
    for (const c of d.code) if (!c.label?.startsWith("Before")) byFile.set(c.path, [...new Set([...(byFile.get(c.path) ?? []), d])]);
  }
  const depend = (from: Draft | undefined, to: Draft | undefined, strong: boolean) => {
    if (!from || !to || from === to) return;
    (strong ? from.strong : from.weak).add(to);
  };
  for (const e of g.edges) {
    if (e.kind !== "call") continue;
    depend(stepOf.get(e.from), stepOf.get(e.to), true);
  }
  for (const d of drafts) {
    if (d.kind !== "symbol") continue;
    // A file's top-level changes (imports, constants) and a changed class's own lines come first.
    for (const c of d.code) depend(d, drafts.find((r) => r.id === `rest:${c.path}`), true);
    for (const s of d.syms) for (const a of symAncestors(s)) depend(d, stepOf.get(a.id), true);
  }
  for (const e of g.edges) {
    if (e.kind !== "import") continue;
    const fromPath = e.from.slice(5);
    // Go imports point at a package directory: every step in a file of that directory.
    const targets = e.to.startsWith("file:") ? byFile.get(e.to.slice(5)) ?? [] : [...byFile.entries()].filter(([p]) => containerOf(p) === e.to).flatMap(([, ds]) => ds);
    for (const from of byFile.get(fromPath) ?? []) for (const to of targets) depend(from, to, false);
  }
  for (const d of drafts) for (const t of [...d.strong, ...d.weak]) t.dependents++;

  const order = (a: Draft, b: Draft) => a.cat - b.cat || a.path.localeCompare(b.path) || a.line - b.line;
  const ordered: Draft[] = [];
  const seen = new Set<Draft>();
  const visit = (d: Draft) => {
    if (seen.has(d)) return;
    seen.add(d);
    for (const t of [...d.strong].sort(order)) visit(t);
    for (const t of [...d.weak].sort(order)) visit(t);
    ordered.push(d);
  };
  // Start from what nothing else depends on (the "top" of the change), then pick up the rest.
  for (const d of [...drafts].sort(order)) if (d.dependents === 0) visit(d);
  for (const d of [...drafts].sort(order)) visit(d);
  // Tests and docs read best at the end, after all the code they exercise or describe.
  ordered.sort((a, b) => Number(a.cat >= Cat.Test) - Number(b.cat >= Cat.Test) || (a.cat >= Cat.Test && b.cat >= Cat.Test ? a.cat - b.cat : 0));

  // Tiny changes that sit next to each other in the order, in the same file, share a step: a big
  // change shouldn't turn into dozens of one-line steps.
  // Classes and structs keep their own step: a type is introduced before the code that uses it.
  const isSmall = (d: Draft) => d.kind === "symbol" && !d.movedFrom && d.syms.length === 1 && d.syms[0]!.symbolKind !== "class" && !d.members.length && d.added + d.deleted <= SMALL;
  const into = new Map<Draft, Draft>();
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1]!;
    const d = ordered[i]!;
    if (!isSmall(d) || prev.path !== d.path || !(isSmall(prev) || (prev.small && prev.syms.length < SMALL_GROUP))) continue;
    if (!prev.small) prev.code[0]!.label = nameOf(prev.syms[0]!);
    d.code[0]!.label = nameOf(d.syms[0]!);
    absorb(prev, d);
    prev.small = true;
    into.set(d, prev);
    ordered.splice(i--, 1);
  }
  if (into.size) {
    const to = (d: Draft) => into.get(d) ?? d;
    for (const d of ordered) {
      d.strong = new Set([...d.strong].map(to).filter((t) => t !== d));
      d.weak = new Set([...d.weak].map(to).filter((t) => t !== d));
    }
    for (const [id, d] of stepOf) stepOf.set(id, to(d));
  }

  // ---------- 3. text ----------

  const num = new Map<Draft, number>(); // 1-based step numbers; step 1 is the overview
  ordered.forEach((d, i) => num.set(d, i + 2));
  const ref = (id: string): string => {
    const d = stepOf.get(id);
    const n = byId.get(id);
    const name = n ? nameOf(n) : id;
    if (d) return `${tick(name)} (step ${num.get(d)})`;
    return n?.kind === "symbol" ? `${tick(name)} in ${tick(base(n.path))}` : tick(name);
  };
  const isCode = (id: string) => id.startsWith("sym:") || id.startsWith("file:");
  const sureCalls = new Set<string>(); // "callerStep>calleeStep" for calls resolved exactly
  for (const e of g.edges) {
    if (e.kind !== "call" || e.status === "removed" || e.confidence === "inferred") continue;
    const a = stepOf.get(e.from);
    const b = stepOf.get(e.to);
    if (a && b && a !== b) sureCalls.add(`${num.get(a)}>${num.get(b)}`);
  }

  const steps: TourStep[] = [];
  for (const d of ordered) {
    const mine = new Set(d.nodes);
    const out = g.edges.filter((e) => mine.has(e.from) && !mine.has(e.to));
    const into = g.edges.filter((e) => mine.has(e.to) && !mine.has(e.from));
    const shown = (e: GraphEdge, id: string) => stepOf.has(id) || e.confidence !== "inferred"; // skip name guesses into unchanged code
    // Overloads share a step, so dedupe on what the reader sees.
    // A call matched only by name (D4) says so.
    const refs = (edges: GraphEdge[], end: "from" | "to") => {
      const sure = new Map<string, boolean>();
      for (const e of edges) if (shown(e, e[end]) && isCode(e[end])) sure.set(ref(e[end]), (sure.get(ref(e[end])) ?? false) || e.kind !== "call" || e.confidence !== "inferred");
      return [...sure].map(([r, ok]) => (ok ? r : r.endsWith(")") ? r.replace(/\)$/, ", matched by name)") : `${r} (matched by name)`));
    };
    const join = (ids: string[], max = 5) => {
      if (!ids.length) return "";
      const head = ids.slice(0, max).join(", ");
      return ids.length > max ? `${head} and ${ids.length - max} more` : head;
    };
    const calls = (s: GraphEdge["status"]) => out.filter((e) => e.kind === "call" && e.status === s);
    const callers = (s: GraphEdge["status"][]) => into.filter((e) => e.kind === "call" && s.includes(e.status));
    const imports = (s: GraphEdge["status"]) => out.filter((e) => e.kind === "import" && e.status === s);

    // Only calls count here: an import ties whole files together, which is too coarse to call "use".
    // Name guesses (D4) don't count either.
    const users = ordered.filter((o) => o !== d && o.kind === "symbol" && sureCalls.has(`${num.get(o)}>${num.get(d)}`) && num.get(o)! > num.get(d)!);
    const usedBy = users.length ? ` It is used by ${users.slice(0, 3).map((u) => `${tick(stepName(u))} (step ${num.get(u)})`).join(", ")}${users.length > 3 ? ` and ${users.length - 3} more` : ""}.` : "";
    // The purpose sentence already names these; the bullets don't repeat them.
    const told = new Set(users.slice(0, 3).map((u) => `(step ${num.get(u)})`));
    const fresh = (ids: string[]) => ids.filter((r) => ![...told].some((t) => r.endsWith(t)));

    const details: string[] = [];
    const comment = firstComment(d.code.flatMap((c) => excerpt(hunksOf(c.path), c)), d.code[0]?.path ?? d.path);
    if (comment) details.push(`The code says: “${comment}”`);
    const merged = d.syms.length > 1 && !d.movedFrom && !d.small;
    if (merged) {
      const decl = d.code.filter((c) => HEADER.test(c.path) && c.label?.startsWith("Declaration")).map((c) => tick(base(c.path)));
      const defs = d.code.filter((c) => !c.label?.startsWith("Declaration"));
      details.push(decl.length ? `Declared in ${decl.join(", ")} and defined in ${tick(base(d.path))}${defs.length > 1 ? ` (${defs.length} definitions)` : ""}.` : `${d.syms.length} overloads with the same name, shown together.`);
    }
    // Symbols folded into this step, by what happened to them. A class that only changed because
    // a member did adds nothing.
    for (const [st, verb] of [["added", "Adds"], ["modified", "Changes"], ["deleted", "Removes"]] as const) {
      const ms = d.members.filter((m) => m.status === st && !(st === "modified" && d.members.some((o) => o.parent === m.id)));
      if (!ms.length) continue;
      const names = ms.slice(0, 8).map((m) => tick(nameOf(m))).join(", ");
      details.push(`${verb} ${names}${ms.length > 8 ? ` and ${ms.length - 8} more` : ""}.`);
    }
    // A call that is both removed and added (it moved with the code, or between overloads) is kept.
    const delta = (added: string[], removed: string[], kept: string[]) => {
      const both = new Set(added.filter((r) => removed.includes(r)));
      return { added: added.filter((r) => !both.has(r)), removed: removed.filter((r) => !both.has(r)), kept: [...new Set([...kept, ...both])] };
    };
    const c = delta(refs(calls("added"), "to"), refs(calls("removed"), "to"), []);
    if (c.added.length) details.push(`Now calls ${join(c.added)}.`);
    if (c.removed.length) details.push(`No longer calls ${join(c.removed)}.`);
    const k = delta(refs(callers(["added"]), "from"), refs(callers(["removed"]), "from"), refs(callers(["unchanged"]), "from"));
    if (fresh(k.added).length) details.push(`Newly called by ${join(fresh(k.added))}.`);
    if (fresh(k.kept).length) details.push(`${d.status === "added" ? "Called" : "Still called"} by ${join(fresh(k.kept))}.`);
    if (k.removed.length) details.push(`No longer called by ${join(k.removed)}.`);
    if (d.kind !== "symbol") {
      const ni = join(refs(imports("added"), "to"));
      if (ni) details.push(`New import of ${ni}.`);
      const gi = join(refs(imports("removed"), "to"));
      if (gi) details.push(`Drops the import of ${gi}.`);
    }
    if (d.file.renamedFrom && d.kind !== "symbol") details.push(`Renamed from ${tick(d.file.renamedFrom)}.`);
    if (g.hunks?.[d.path]?.truncated) details.push("The embedded diff of this file is cut short; the full diff is on GitHub.");

    // What later steps use this one for: the thread that ties the tour together.
    steps.push({
      id: d.id,
      kind: d.kind,
      status: d.status,
      title: titleOf(d),
      purpose: purposeOf(d) + usedBy,
      details,
      code: d.code,
      nodes: d.nodes,
      path: d.path,
      added: d.added,
      deleted: d.deleted,
    });
  }

  if (noise.length) {
    steps.push({
      id: "group:generated",
      kind: "group",
      status: "modified",
      title: "Generated and vendored files",
      purpose: `${noise.length} generated or vendored ${noise.length === 1 ? "file changes" : "files change"} too. They follow from the steps above, so the tour skips their code.`,
      details: noise.slice(0, 12).map((f) => `${tick(f.path)}: +${f.added} −${f.deleted}`).concat(noise.length > 12 ? [`and ${noise.length - 12} more`] : []),
      code: [],
      nodes: noise.map((f) => f.id),
      added: noise.reduce((s, f) => s + f.added, 0),
      deleted: noise.reduce((s, f) => s + f.deleted, 0),
    });
  }

  return { version: 1, steps: [overview(g, steps), ...steps, recap(g, steps)] };

  // ---------- helpers that read the graph ----------

  function nameOf(n: GraphNode): string {
    if (n.kind !== "symbol") return n.kind === "file" ? base(n.path) : n.label;
    const parent = n.parent ? byId.get(n.parent) : null;
    const sep = /\.(c|cc|cpp|cxx|cu|h|hh|hpp|cuh)$/.test(n.path) ? "::" : ".";
    return parent?.kind === "symbol" && !n.label.includes(sep) ? `${parent.label}${sep}${n.label}` : n.label;
  }

  function kindWord(n: GraphNode): string {
    if (n.symbolKind === "function") return "function";
    if (n.symbolKind === "method") return "method";
    const first = lineAt(n.path, n.status === "deleted" ? "base" : "head", n.lines?.[0] ?? 0) ?? "";
    for (const k of ["struct", "interface", "enum", "union"]) if (new RegExp(`\\b${k}\\b`).test(first)) return k;
    return "class";
  }

  function lineAt(path: string, side: "base" | "head", n: number): string | undefined {
    for (const h of hunksOf(path)) {
      let o = h.oldStart;
      let nn = h.newStart;
      for (const raw of h.lines) {
        const c = raw[0];
        if (side === "head" && c !== "-" && c !== "\\" && nn === n) return raw.slice(1);
        if (side === "base" && c !== "+" && c !== "\\" && o === n) return raw.slice(1);
        if (c === "+") nn++;
        else if (c === "-") o++;
        else if (c === " ") (o++, nn++);
      }
    }
    return undefined;
  }

  function stepName(d: Draft): string {
    if (d.syms.length) return nameOf(d.syms.find((s) => !HEADER.test(s.path)) ?? d.syms[0]!);
    return base(d.path);
  }

  function names(ns: GraphNode[], max = 3): string {
    const list = ns.slice(0, max).map((n) => tick(nameOf(n)));
    if (ns.length > max) return `${list.join(", ")} and ${ns.length - max} more`;
    return list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0] ?? "";
  }

  function titleOf(d: Draft): string {
    const verb = d.status === "added" ? "Add" : d.status === "deleted" ? "Remove" : "Change";
    if (d.small) {
      const sts = new Set(d.syms.map((x) => x.status));
      const v = sts.size === 1 && sts.has("added") ? "Add" : sts.size === 1 && sts.has("deleted") ? "Remove" : "Small changes:";
      return `${v} ${names(d.syms)}`;
    }
    if (d.movedFrom) {
      const s = d.syms[0]!;
      return `Move ${kindWord(s)} ${tick(nameOf(s))} to ${tick(base(d.path))}`;
    }
    if (d.kind === "symbol") {
      const s = d.syms.find((x) => !HEADER.test(x.path)) ?? d.syms[0]!;
      return `${verb} ${kindWord(s)} ${tick(nameOf(s))}`;
    }
    const file = tick(base(d.path));
    if (d.kind === "rest") return d.status === "added" ? `Create ${file}` : `Top-level changes in ${file}`;
    if (d.cat === Cat.Test) return d.status === "added" || (d.added > 0 && d.deleted === 0) ? `Add tests in ${file}` : `Update tests in ${file}`;
    if (d.cat === Cat.Docs) return d.status === "added" ? `Add docs: ${file}` : `Update docs: ${file}`;
    if (d.status === "renamed") return `Rename ${tick(base(d.file.renamedFrom ?? d.path))} to ${file}`;
    return `${d.status === "added" ? "Add" : d.status === "deleted" ? "Delete" : "Change"} ${file}`;
  }

  function purposeOf(d: Draft): string {
    const where = tick(d.path);
    const size = d.added || d.deleted ? ` (+${d.added} −${d.deleted} lines)` : "";
    if (d.small) return `${d.syms.length} small changes in ${where}, read together${size}.`;
    if (d.movedFrom) return `${tick(nameOf(d.syms[0]!))} moves from ${tick(d.movedFrom)} to ${where}${size}. The code shows it before and after.`;
    if (d.kind === "symbol") {
      const s = d.syms.find((x) => !HEADER.test(x.path)) ?? d.syms[0]!;
      const owner = s.parent && byId.get(s.parent)?.kind === "symbol" ? ` of ${tick(byId.get(s.parent)!.label)}` : "";
      if (d.status === "added") return `A new ${kindWord(s)}${owner} in ${where}${size}.`;
      if (d.status === "deleted") return `The ${kindWord(s)} ${tick(nameOf(s))}${owner} is removed from ${where}${size}.`;
      return `The ${kindWord(s)} ${tick(nameOf(s))}${owner} in ${where} changes${size}.`;
    }
    if (d.kind === "rest") {
      return d.status === "added"
        ? `A new file. This step shows its code outside any function or class: imports, constants, macros and setup${size}.`
        : `Changes in ${where} that sit outside any function or class, such as imports, constants, macros or registrations${size}.`;
    }
    if (d.cat === Cat.Test) return `Tests for the change in ${where}${size}.`;
    if (d.cat === Cat.Docs) return `Documentation in ${where}${size}.`;
    if (d.status === "renamed" && !d.added && !d.deleted) return `${where} moves from ${tick(d.file.renamedFrom ?? "")} with no content change.`;
    const early = d.cat === Cat.Definition ? " It comes early: definition, config and build files usually declare what the code relies on." : "";
    const verb = d.status === "added" ? "A new file" : d.status === "deleted" ? "The file is deleted" : "The file changes";
    return `${verb}: ${where}${size}.${early}`;
  }
}

// The container node id of a file's directory ("sys:x" or "mod:x/y"), for Go package imports.
function containerOf(path: string): string {
  const dir = dirOf(path);
  return dir.includes("/") ? `mod:${dir}` : `sys:${dir || "."}`;
}

// The leading comment or docstring of the added code (within its first few lines): often the
// author's own one-line purpose. Comments deeper in a body describe a detail, not the whole.
const LEAD_LINES = 8;

export function firstComment(lines: ExLine[], path: string): string | null {
  const hash = HASH_COMMENTS.test(path);
  const parts: string[] = [];
  let inBlock = false;
  let quote: string | null = null;
  let code = 0; // non-blank, non-comment added lines seen so far
  for (const l of lines) {
    if (l.t !== "+") {
      if (parts.length) break;
      continue;
    }
    const s = l.text.trim();
    if (!s) continue;
    if (!parts.length && !inBlock && !quote && code >= LEAD_LINES) break;
    let text: string | null = null;
    if (quote) {
      const end = s.indexOf(quote);
      text = end >= 0 ? s.slice(0, end) : s;
      if (end >= 0) quote = null;
    } else if (inBlock) {
      const end = s.indexOf("*/");
      text = (end >= 0 ? s.slice(0, end) : s).replace(/^\*+\s?/, "");
      if (end >= 0) inBlock = false;
    } else if (hash && /^#(?!!)/.test(s)) {
      text = s.replace(/^#+\s?/, "");
    } else if (!hash && s.startsWith("//")) {
      text = s.replace(/^\/\/+\s?/, "");
    } else if (!hash && s.startsWith("/*")) {
      const end = s.indexOf("*/", 2);
      text = (end >= 0 ? s.slice(2, end) : s.slice(2)).replace(/^\*+\s?/, "");
      if (end < 0) inBlock = true;
    } else if (hash && /^[rbuRBU]?("""|''')/.test(s)) {
      const q = s.match(/("""|''')/)![1]!;
      const rest = s.slice(s.indexOf(q) + 3);
      const end = rest.indexOf(q);
      text = end >= 0 ? rest.slice(0, end) : rest;
      if (end < 0) quote = q;
    } else if (parts.length) {
      break;
    } else {
      code++;
    }
    if (text === null) continue;
    text = text.trim();
    // Skip noise: lint pragmas, license lines, separators, commented-out code.
    if (!text || /^(noqa|type:|pylint|eslint|prettier|ts-|@ts-|clang-format|NOLINT|SPDX|Copyright|TODO\b|FIXME\b)/i.test(text) || /^[-=*#/_\s]+$/.test(text) || /[;{}]$/.test(text)) {
      if (parts.length && !quote && !inBlock) break;
      continue;
    }
    parts.push(text);
    if (parts.join(" ").length > 220) break;
  }
  if (!parts.length) return null;
  const joined = parts.join(" ").replace(/\s+/g, " ").trim();
  return joined.length > 240 ? `${joined.slice(0, 237).trimEnd()}…` : joined;
}

// The opening of a commit body or PR description, as plain prose: no HTML comments, images,
// headings, checklists, trailers or quoted templates. Up to two paragraphs.
export function description(body: string, max = 600): string {
  const cleaned = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/<[^>]+>/g, "")
    .split("\n")
    .filter(
      (l) =>
        !/^\s*(#{1,6}\s|[-*]\s*\[[ xX]\]|>|```)/.test(l) &&
        !/^\s*(Signed-off-by|Co-authored-by|Reviewed-by|Pull Request resolved|Differential Revision|Approved by|ghstack-source-id|cc)\b\s*[:@]?/i.test(l) &&
        !/^\s*(Fixes|Closes|Resolves|Fix|Close|Resolve)\s+(#\d+|https?:\/\/\S+|[\w.-]+\/[\w.-]+#\d+)\s*\.?\s*$/i.test(l),
    )
    .join("\n");
  const paras = cleaned
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 1);
  let out = "";
  for (const p of paras.slice(0, 2)) {
    if (out && out.length + p.length > max) break;
    out = out ? `${out} ${p}` : p;
  }
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

function systemsOf(g: Graph): string[] {
  const counts = new Map<string, number>();
  for (const n of g.nodes) {
    if (n.kind !== "file" || n.status === "unchanged") continue;
    const top = n.path.includes("/") ? n.path.slice(0, n.path.indexOf("/")) : "(root files)";
    counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s, c]) => `${tick(s)} (${c} ${c === 1 ? "file" : "files"})`);
}

function overview(g: Graph, steps: TourStep[]): TourStep {
  const m = g.meta;
  const [subject, ...body] = m.message.split("\n");
  const text = description(body.join("\n"));
  const what = m.source.kind === "pr" ? `pull request #${m.source.number}` : "commit";
  const st = m.stats;
  const purpose = text
    ? `In the author's words: “${text}”`
    : `This ${what} changes ${st.changedFiles} ${st.changedFiles === 1 ? "file" : "files"} (+${st.added} −${st.deleted} lines)${m.author ? ` and is by ${m.author.name}` : ""}.`;
  const details = [
    ...(text ? [`It changes ${st.changedFiles} ${st.changedFiles === 1 ? "file" : "files"} (+${st.added} −${st.deleted} lines)${m.author ? `, by ${m.author.name}` : ""}.`] : []),
    `Areas touched: ${systemsOf(g).join(", ")}.`,
    `${steps.length} ${steps.length === 1 ? "step follows" : "steps follow"}, one change at a time: first the main point, then what it does, then the code.`,
    "Building blocks come first: new or changed definitions, types and helpers appear before the code that uses them, and tests come last.",
  ];
  if (st.calls && (st.calls.added || st.calls.removed)) details.push(`Along the way, ${st.calls.added} calls are added and ${st.calls.removed} removed between functions.`);
  if (st.edges && (st.edges.added || st.edges.removed)) details.push(`${st.edges.added} imports are added and ${st.edges.removed} removed between files.`);
  return {
    id: "overview",
    kind: "overview",
    status: "modified",
    title: `What this ${m.source.kind === "pr" ? "pull request" : "commit"} does`,
    purpose,
    details,
    code: [],
    nodes: [],
    added: st.added,
    deleted: st.deleted,
  };
}

function recap(g: Graph, steps: TourStep[]): TourStep {
  const what = g.meta.source.kind === "pr" ? "pull request" : "commit";
  return {
    id: "recap",
    kind: "recap",
    status: "modified",
    title: "Recap",
    purpose: `That is the whole ${what}. In the order you read it:`,
    details: steps.map((s, i) => `${s.title} (step ${i + 2})`),
    code: [],
    nodes: [],
    added: g.meta.stats.added,
    deleted: g.meta.stats.deleted,
  };
}
