// Parse `git diff -U3` output into hunks per file, plus the exact line numbers each file added
// (on the head side) and deleted (on the base side), for mapping the change onto symbols.

import type { Hunk } from "./types.ts";

export interface FileDiff {
  path: string; // head path (base path for deleted files)
  oldPath: string;
  hunks: Hunk[];
  addedLines: Set<number>; // head-side line numbers
  deletedLines: Set<number>; // base-side line numbers
}

const unquote = (p: string) => {
  // git quotes paths with unusual characters: "a/sp\303\251cial.txt"
  if (!p.startsWith('"')) return p;
  const bytes: number[] = [];
  const s = p.slice(1, -1);
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\") {
      const n = s[i + 1]!;
      if (/[0-7]/.test(n)) {
        bytes.push(parseInt(s.slice(i + 1, i + 4), 8));
        i += 3;
      } else {
        bytes.push(({ n: 10, t: 9, '"': 34, "\\": 92 } as Record<string, number>)[n] ?? n.charCodeAt(0));
        i += 1;
      }
    } else bytes.push(...new TextEncoder().encode(s[i]!));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
};

const stripPrefix = (p: string) => {
  const u = unquote(p);
  return u === "/dev/null" ? null : u.replace(/^[ab]\//, "");
};

export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | null = null;
  let hunk: Hunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let oldPath: string | null = null;

  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      cur = null;
      hunk = null;
      oldPath = null;
      continue;
    }
    if (!hunk && line.startsWith("--- ")) {
      oldPath = stripPrefix(line.slice(4));
      continue;
    }
    if (!hunk && line.startsWith("+++ ")) {
      const newPath = stripPrefix(line.slice(4));
      const path = newPath ?? oldPath!;
      cur = { path, oldPath: oldPath ?? path, hunks: [], addedLines: new Set(), deletedLines: new Set() };
      files.push(cur);
      continue;
    }
    const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/);
    if (m && cur) {
      hunk = { oldStart: +m[1]!, oldLines: m[2] === undefined ? 1 : +m[2], newStart: +m[3]!, newLines: m[4] === undefined ? 1 : +m[4], header: m[5] ?? "", lines: [] };
      cur.hunks.push(hunk);
      oldLine = hunk.oldStart;
      newLine = hunk.newStart;
      continue;
    }
    if (!hunk || !cur) continue;
    const c = line[0];
    if (c === "+") {
      cur.addedLines.add(newLine++);
      hunk.lines.push(line);
    } else if (c === "-") {
      cur.deletedLines.add(oldLine++);
      hunk.lines.push(line);
    } else if (c === " ") {
      oldLine++;
      newLine++;
      hunk.lines.push(line);
    } else if (c === "\\") {
      hunk.lines.push(line); // "\ No newline at end of file"
    } else {
      hunk = null; // end of this file's hunks (e.g. a blank trailing line)
    }
  }
  return files;
}

// Very long lines (minified or inlined code, such as a committed HTML report) are cut to this
// many characters, with a note of how much was cut: one such line can weigh megabytes.
export const MAX_LINE = 500;
const shortLine = (l: string) => (l.length <= MAX_LINE + 1 ? l : `${l.slice(0, MAX_LINE + 1)} … [${(l.length - MAX_LINE - 1).toLocaleString("en-US")} more characters]`);

// Keep the embedded diff bounded: big generated diffs would otherwise dominate the page.
export function capHunks(diffs: FileDiff[], perFile = 800, total = 30_000): Record<string, { hunks: Hunk[]; truncated?: boolean }> {
  const out: Record<string, { hunks: Hunk[]; truncated?: boolean }> = {};
  let budget = total;
  for (const d of diffs) {
    let left = Math.min(perFile, budget);
    const hunks: Hunk[] = [];
    let truncated = false;
    for (const raw of d.hunks) {
      const h = raw.lines.some((l) => l.length > MAX_LINE + 1) ? { ...raw, lines: raw.lines.map(shortLine) } : raw;
      if (left <= 0) {
        truncated = true;
        break;
      }
      if (h.lines.length > left) {
        hunks.push({ ...h, lines: h.lines.slice(0, left) });
        truncated = true;
        left = 0;
        break;
      }
      hunks.push(h);
      left -= h.lines.length;
    }
    budget -= Math.min(perFile, budget) - left;
    if (hunks.length) out[d.path] = truncated ? { hunks, truncated } : { hunks };
  }
  return out;
}
