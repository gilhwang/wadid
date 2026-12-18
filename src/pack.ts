// The page carries graph.json in a compact form, unpacked by the viewer:
//   - unchanged files are bare paths (each one is fully determined by its path, see unchangedFileNode);
//   - edges are flat integer quads [from, to, flags, weight], where from/to index the node list
//     [...nodes, ...unchangedFiles] and flags = status | kind << 2 | confidence << 3.
// For pytorch this takes 48k edges from about 7 MB of JSON to under 1 MB.

import { unchangedFileNode } from "./paths.ts";
import type { EdgeStatus, Graph, GraphEdge, GraphNode } from "./types.ts";

export interface PackedGraph extends Omit<Graph, "edges"> {
  unchangedFiles: string[];
  edgePack: number[];
}

const STATUS: EdgeStatus[] = ["unchanged", "added", "removed"];
const KIND: GraphEdge["kind"][] = ["import", "call"];
const CONF: (GraphEdge["confidence"] | undefined)[] = [undefined, "resolved", "inferred"];

const plain = (n: GraphNode) => n.kind === "file" && n.status === "unchanged" && !n.ai;

export function packGraph(graph: Graph): PackedGraph {
  const nodes = graph.nodes.filter((n) => !plain(n));
  const unchangedFiles = graph.nodes.filter(plain).map((n) => n.path);
  const index = new Map<string, number>();
  nodes.forEach((n, i) => index.set(n.id, i));
  unchangedFiles.forEach((p, i) => index.set(`file:${p}`, nodes.length + i));
  const edgePack: number[] = [];
  for (const e of graph.edges) {
    const from = index.get(e.from);
    const to = index.get(e.to);
    if (from === undefined || to === undefined) continue;
    edgePack.push(from, to, STATUS.indexOf(e.status) | (KIND.indexOf(e.kind) << 2) | (CONF.indexOf(e.confidence) << 3), e.weight);
  }
  const { edges: _edges, ...rest } = graph;
  return { ...rest, nodes, unchangedFiles, edgePack };
}

export function unpackGraph(p: PackedGraph): Graph {
  const nodes = [...p.nodes, ...p.unchangedFiles.map(unchangedFileNode)];
  const edges: GraphEdge[] = [];
  for (let i = 0; i + 3 < p.edgePack.length; i += 4) {
    const flags = p.edgePack[i + 2]!;
    const e: GraphEdge = {
      from: nodes[p.edgePack[i]!]!.id,
      to: nodes[p.edgePack[i + 1]!]!.id,
      kind: KIND[(flags >> 2) & 1]!,
      status: STATUS[flags & 3]!,
      weight: p.edgePack[i + 3]!,
    };
    const conf = CONF[(flags >> 3) & 3];
    if (conf) e.confidence = conf;
    edges.push(e);
  }
  const { unchangedFiles: _u, edgePack: _e, ...rest } = p;
  return { ...rest, nodes, edges };
}
