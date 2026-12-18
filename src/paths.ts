// Path → node helpers shared by the CLI and the viewer (which rebuilds unchanged files from paths).

import { tagsFor } from "./tags.ts";
import type { GraphNode } from "./types.ts";

export const ROOT_SYSTEM = "sys:.";

export function containerId(dir: string): string {
  return dir.includes("/") ? `mod:${dir}` : `sys:${dir}`;
}

export function fileParentId(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? ROOT_SYSTEM : containerId(path.slice(0, i));
}

export function unchangedFileNode(path: string): GraphNode {
  return {
    id: `file:${path}`,
    kind: "file",
    parent: fileParentId(path),
    label: path.slice(path.lastIndexOf("/") + 1),
    path,
    status: "unchanged",
    added: 0,
    deleted: 0,
    tags: tagsFor(path),
  };
}
