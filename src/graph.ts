// Stages 4–5 (file level): build the system → module → file hierarchy for the whole codebase
// and lay the change on top of it. Purely deterministic: no parsing, no AI.

import { createHash } from "node:crypto";
import { containerId, ROOT_SYSTEM, unchangedFileNode } from "./paths.ts";
import type { DepsResult } from "./deps.ts";
import type { FileChange, Graph, GraphMeta, GraphNode, Tag } from "./types.ts";

export interface BuildInput {
  meta: Omit<GraphMeta, "stats">;
  headFiles: string[]; // every file at the head commit
  changes: FileChange[];
  deps?: DepsResult; // dependency edges, symbols and hunks (M2/M3)
}

interface Acc {
  node: GraphNode;
  addedFiles: number;
  deletedFiles: number;
  tags: Set<Tag> | null; // intersection of the tags of every file below
}

export function buildGraph({ meta, headFiles, changes, deps }: BuildInput): Graph {
  const changeByPath = new Map(changes.map((c) => [c.path, c]));
  // Deleted files exist only on the base side; everything else is in the head tree.
  const allFiles = new Set(headFiles);
  for (const c of changes) if (c.status === "deleted") allFiles.add(c.path);

  const containers = new Map<string, Acc>();
  const files: GraphNode[] = [];

  const getContainer = (id: string): Acc => {
    let acc = containers.get(id);
    if (acc) return acc;
    const isRoot = id === ROOT_SYSTEM;
    const path = isRoot ? "" : id.slice(4);
    const slash = path.lastIndexOf("/");
    acc = {
      node: {
        id,
        kind: id.startsWith("sys:") ? "system" : "module",
        parent: slash < 0 ? null : containerId(path.slice(0, slash)),
        label: isRoot ? "(root files)" : path.slice(slash + 1),
        path,
        status: "unchanged",
        added: 0,
        deleted: 0,
        tags: [],
        files: 0,
        changedFiles: 0,
        mix: { added: 0, modified: 0, deleted: 0 },
      },
      addedFiles: 0,
      deletedFiles: 0,
      tags: null,
    };
    containers.set(id, acc);
    if (acc.node.parent) getContainer(acc.node.parent);
    return acc;
  };

  for (const path of [...allFiles].sort()) {
    const change = changeByPath.get(path);
    const node = unchangedFileNode(path);
    if (change) {
      node.status = change.status;
      node.added = change.added;
      node.deleted = change.deleted;
      node.diffAnchor = `diff-${createHash("sha256").update(path).digest("hex")}`;
      if (change.renamedFrom) node.renamedFrom = change.renamedFrom;
      if (change.binary) node.binary = true;
    }
    const { status, tags } = node;
    files.push(node);

    // Roll the file up through every ancestor container.
    const churn = node.added + node.deleted;
    const mixKey = status === "added" ? "added" : status === "deleted" ? "deleted" : "modified";
    for (let id: string | null = node.parent; id; ) {
      const acc = getContainer(id);
      const c = acc.node;
      c.files! += 1;
      acc.tags = acc.tags ? new Set(tags.filter((t) => acc.tags!.has(t))) : new Set(tags);
      if (change) {
        c.changedFiles! += 1;
        c.added += node.added;
        c.deleted += node.deleted;
        c.mix![mixKey] += churn;
        if (status === "added") acc.addedFiles += 1;
        if (status === "deleted") acc.deletedFiles += 1;
      }
      id = c.parent;
    }
  }

  for (const acc of containers.values()) {
    const c = acc.node;
    c.tags = [...(acc.tags ?? [])];
    if (c.changedFiles === 0) c.status = "unchanged";
    else if (acc.addedFiles === c.files) c.status = "added";
    else if (acc.deletedFiles === c.files) c.status = "deleted";
    else c.status = "modified";
  }

  const byStatus = { added: 0, modified: 0, deleted: 0, renamed: 0 };
  for (const c of changes) byStatus[c.status] += 1;

  const containerNodes = [...containers.values()].map((a) => a.node).sort((a, b) => a.path.localeCompare(b.path));
  const symbols = (deps?.symbols ?? []).filter((n) => allFiles.has(n.path));
  const ids = new Set([...containers.keys(), ...files.map((f) => f.id), ...symbols.map((s) => s.id)]);
  const edges = (deps?.edges ?? []).filter((e) => ids.has(e.from) && ids.has(e.to));
  return {
    meta: {
      ...meta,
      stats: {
        files: headFiles.length,
        changedFiles: changes.length,
        added: changes.reduce((s, c) => s + c.added, 0),
        deleted: changes.reduce((s, c) => s + c.deleted, 0),
        byStatus,
        ...(deps ? { edges: deps.stats.edges, calls: deps.stats.calls, languages: deps.stats.languages } : {}),
      },
    },
    nodes: [...containerNodes, ...files, ...symbols],
    edges,
    groups: [], // AI grouping arrives in M4
    ...(deps ? { hunks: deps.hunks } : {}),
  };
}
