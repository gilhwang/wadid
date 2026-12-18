// Stage 1a: turn user input into a target (repo + commit or PR).

export type Target =
  | { owner: string; repo: string; kind: "commit"; sha: string }
  | { owner: string; repo: string; kind: "pr"; number: number };

const NAME = "[A-Za-z0-9_.-]+";
const SHA = "[0-9a-fA-F]{7,40}";

const PATTERNS: [RegExp, (m: RegExpMatchArray) => Target][] = [
  [
    new RegExp(`^(?:https?://)?github\\.com/(${NAME})/(${NAME})/commit/(${SHA})/?(?:[?#].*)?$`),
    (m) => ({ owner: m[1]!, repo: m[2]!, kind: "commit", sha: m[3]!.toLowerCase() }),
  ],
  [
    // PR URLs, including /pull/N/files and /pull/N/commits
    new RegExp(`^(?:https?://)?github\\.com/(${NAME})/(${NAME})/pull/(\\d+)(?:/[^?#]*)?(?:[?#].*)?$`),
    (m) => ({ owner: m[1]!, repo: m[2]!, kind: "pr", number: Number(m[3]) }),
  ],
  [
    new RegExp(`^(${NAME})/(${NAME})@(${SHA})$`),
    (m) => ({ owner: m[1]!, repo: m[2]!, kind: "commit", sha: m[3]!.toLowerCase() }),
  ],
  [new RegExp(`^(${NAME})/(${NAME})#(\\d+)$`), (m) => ({ owner: m[1]!, repo: m[2]!, kind: "pr", number: Number(m[3]) })],
];

export function parseTarget(input: string): Target {
  const s = input.trim();
  for (const [re, make] of PATTERNS) {
    const m = s.match(re);
    if (m) {
      const t = make(m);
      return { ...t, repo: t.repo.replace(/\.git$/, "") };
    }
  }
  throw new Error(
    `Unrecognized input: ${input}\n` +
      "Expected a GitHub commit or PR URL, owner/repo@<sha>, or owner/repo#<pr-number>.",
  );
}
