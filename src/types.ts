// graph.json: the stable contract between the CLI, the AI layer and the viewer (PLAN §4.2).

export type Status = "added" | "modified" | "deleted" | "renamed" | "unchanged";
export type NodeKind = "system" | "module" | "file" | "symbol";
export type SymbolKind = "class" | "function" | "method";
export type Tag = "test" | "generated" | "vendor" | "docs";

export interface GraphNode {
  id: string; // "sys:torch", "mod:torch/_inductor", "file:torch/_inductor/decomposition.py"
  kind: NodeKind;
  parent: string | null;
  label: string;
  path: string; // repo-relative path ("" for the root-files system node)
  status: Status;
  added: number; // lines added (rolled up for containers)
  deleted: number; // lines deleted (rolled up for containers)
  tags: Tag[]; // containers carry a tag only when every file under them has it
  // files only
  renamedFrom?: string;
  binary?: boolean;
  diffAnchor?: string; // GitHub "#diff-<sha256(path)>" anchor for changed files
  // symbols only
  symbolKind?: SymbolKind;
  lines?: [number, number]; // head-side line range (base side for deleted symbols)
  baseLines?: [number, number]; // base-side line range, when the symbol exists on both sides
  // containers only
  files?: number; // files under this container (union of both sides)
  changedFiles?: number;
  mix?: { added: number; modified: number; deleted: number }; // churn by file status
  ai?: { summary?: string };
}

export type EdgeStatus = "added" | "removed" | "unchanged";

// Edges are stored at the finest level they are known at: imports between files (or, for Go,
// from a file to a package directory), calls between symbols. The viewer aggregates them upward.
export interface GraphEdge {
  from: string;
  to: string;
  kind: "import" | "call";
  status: EdgeStatus;
  weight: number;
  // calls only: "resolved" when the name matched one definition, "inferred" when it matched several
  confidence?: "resolved" | "inferred";
}

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: string[]; // with their "+", "-" or " " prefix
}

export interface Source {
  kind: "commit" | "pr";
  url: string;
  number?: number;
}

export interface Author {
  name: string; // display name (git author name, or the GitHub login)
  login?: string; // GitHub login, when the commit is linked to an account
}

export interface GraphMeta {
  repo: string; // "owner/repo"
  commit: string; // head sha
  parent: string; // base sha (first parent, or the PR merge base)
  message: string;
  author?: Author; // optional: older graph.json files lack it
  source: Source;
  generatedAt: string;
  wadidVersion: string;
  stats: {
    files: number; // files in the repo at head
    changedFiles: number;
    added: number;
    deleted: number;
    byStatus: Record<Exclude<Status, "unchanged">, number>;
    edges?: { added: number; removed: number; total: number }; // import edges
    calls?: { added: number; removed: number; total: number }; // call edges
    languages?: Record<string, number>; // parsed source files at head, by language
  };
}

export interface Graph {
  meta: GraphMeta;
  nodes: GraphNode[];
  edges: GraphEdge[];
  groups: unknown[];
  hunks?: Record<string, { hunks: Hunk[]; truncated?: boolean }>; // diff per changed file (head path)
  tour?: Tour; // the guided tour (tour.ts); render builds it when an older graph.json lacks it
  ai?: GraphAi; // AI insights for the whole change, merged from enrichment.json (enrich.ts, PLAN §5)
}

// ---------- AI insights (M4, PLAN §5; written by the host agent, validated by enrich.ts) ----------

// A line range in one step's code excerpt: head-side numbers for added and context lines,
// base-side numbers for removed lines.
export interface Cite {
  path: string;
  side: "head" | "base";
  lines: [number, number];
}

export interface AiClaim {
  text: string;
  cites: Cite[]; // at least one, inside the step's excerpt
}

export interface AiFlag {
  level: "info" | "warn";
  text: string;
  cites?: Cite[]; // step flags
  nodes?: string[]; // cross-cutting flags
}

export interface TourStepAi {
  title?: string;
  purpose?: string;
  behavior?: AiClaim[];
  flags?: AiFlag[];
  tests?: string;
  collapse?: boolean; // a mechanical step the viewer folds together with its collapsed neighbors
}

export interface Chapter {
  title: string;
  intro?: string;
  steps: string[]; // consecutive tour step ids, in tour order
}

export interface Evidence {
  source: "pr" | "commit" | "comment" | "session";
  quote: string;
}

export interface GraphAi {
  by: string; // the agent and model that wrote it
  intent?: { text: string; evidence: Evidence[]; guess?: boolean }; // guess: no evidence held up
  glossary?: { term: string; text: string }[];
  chapters?: Chapter[];
  flags?: AiFlag[]; // cross-cutting
  recap?: string;
}

// ---------- guided tour ----------

// Which part of a file's diff a step shows (see excerpt.ts).
export interface TourCode {
  path: string; // head path (base path for deleted files), the key into Graph.hunks
  whole?: boolean; // every changed line of the file
  head?: [number, number] | null; // head-side line range for "+" lines
  base?: [number, number] | null; // base-side line range for "-" lines
  skipHead?: [number, number][]; // ranges covered by other steps
  skipBase?: [number, number][];
  label?: string; // e.g. "Declaration" / "Definition" when a step shows several places
}

export type TourStepKind = "overview" | "symbol" | "file" | "rest" | "group" | "recap";

// One step of the tour. The text is deterministic (built from the graph); `ai` holds optional
// enrichment (M4) that the viewer shows instead when present. Step ids are stable across runs.
export interface TourStep {
  id: string; // "overview", "recap", a node id ("sym:…", "file:…"), "rest:<path>" or "group:<name>"
  kind: TourStepKind;
  status: Status;
  title: string; // the main point, e.g. "Add function `foo()`"
  purpose: string; // one or two sentences: what this is and where it fits
  details: string[]; // short bullets (calls, callers, imports, members). `code` spans; "step N" becomes a link
  code: TourCode[];
  nodes: string[]; // graph node ids the step covers
  path?: string; // the file it lives in
  added: number;
  deleted: number;
  ai?: TourStepAi;
}

export interface Tour {
  version: 1;
  steps: TourStep[]; // in reading order: overview first, recap last
}

// One changed file, as reported by `git diff --numstat --name-status`.
export interface FileChange {
  path: string;
  status: Exclude<Status, "unchanged">;
  added: number;
  deleted: number;
  binary: boolean;
  renamedFrom?: string;
}
