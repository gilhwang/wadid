// Cut the part of a file's diff that belongs to one tour step: the changed lines inside a line
// range (head side for "+" lines, base side for "-" lines), minus the ranges other steps cover,
// with a little unchanged context around them. Shared by the tour builder and the viewer.

import type { Hunk, TourCode } from "./types.ts";

export interface ExLine {
  t: "+" | "-" | " " | "\\" | "gap";
  old?: number; // base-side line number
  new?: number; // head-side line number
  text: string; // without the diff prefix; for "gap", the hunk header (an enclosing function, if any)
}

type Range = [number, number];
const inside = (n: number, r: Range | null | undefined) => !!r && n >= r[0] && n <= r[1];
const inAny = (n: number, rs: Range[] | undefined) => !!rs && rs.some((r) => inside(n, r));

export function excerpt(hunks: Hunk[], code: TourCode, context = 3): ExLine[] {
  const out: ExLine[] = [];
  for (const h of hunks) {
    // Number every line of the hunk.
    const lines: ExLine[] = [];
    let o = h.oldStart;
    let n = h.newStart;
    for (const raw of h.lines) {
      const c = raw[0];
      const text = raw.slice(1);
      if (c === "+") lines.push({ t: "+", new: n++, text });
      else if (c === "-") lines.push({ t: "-", old: o++, text });
      else if (c === "\\") lines.push({ t: "\\", text: raw });
      else lines.push({ t: " ", old: o++, new: n++, text });
    }
    // Pick the changed lines this step owns.
    const pick = lines.map((l) => {
      if (l.t === "+") return (code.whole || inside(l.new!, code.head)) && !inAny(l.new!, code.skipHead);
      if (l.t === "-") return (code.whole || inside(l.old!, code.base)) && !inAny(l.old!, code.skipBase);
      return false;
    });
    if (!pick.some(Boolean)) continue;
    // Add unchanged context around them (never another step's changed lines).
    const keep = [...pick];
    pick.forEach((p, i) => {
      if (!p) return;
      for (let d = 1; d <= context; d++) {
        for (const j of [i - d, i + d]) if (lines[j] && (lines[j]!.t === " " || lines[j]!.t === "\\")) keep[j] = true;
      }
    });
    let prev = -2;
    keep.forEach((k, i) => {
      if (!k) return;
      if (i !== prev + 1) {
        const at = lines[i]!;
        out.push({ t: "gap", old: at.old, new: at.new, text: h.header });
      }
      out.push(lines[i]!);
      prev = i;
    });
  }
  return out;
}

// How many changed lines an excerpt holds.
export const changedCount = (ex: ExLine[]) => ex.filter((l) => l.t === "+" || l.t === "-").length;
