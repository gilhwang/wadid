// graph.json: the stable contract between the CLI, the AI layer and the viewer (PLAN §4.2).

export type Status = "added" | "modified" | "deleted" | "renamed" | "unchanged";
export type NodeKind = "system" | "module" | "file";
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
  // containers only
  files?: number; // files under this container (union of both sides)
  changedFiles?: number;
  mix?: { added: number; modified: number; deleted: number }; // churn by file status
  ai?: { summary?: string };
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: "import" | "call";
  status: "added" | "removed" | "unchanged";
  weight: number;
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
  };
}

export interface Graph {
  meta: GraphMeta;
  nodes: GraphNode[];
  edges: GraphEdge[];
  groups: unknown[];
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
