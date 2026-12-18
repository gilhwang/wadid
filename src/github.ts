// GitHub REST access for metadata (commit parents, PR head and merge base).

let cachedToken: string | null | undefined;

// GITHUB_TOKEN, then GH_TOKEN, then `gh auth token`. Null when none is available (public repos still work).
export function githubToken(): string | null {
  if (cachedToken !== undefined) return cachedToken;
  cachedToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  if (!cachedToken) {
    try {
      const r = Bun.spawnSync(["gh", "auth", "token"], { stdout: "pipe", stderr: "ignore" });
      const out = r.stdout.toString().trim();
      if (r.exitCode === 0 && out) cachedToken = out;
    } catch {
      // gh not installed
    }
  }
  return cachedToken;
}

export async function githubApi<T>(path: string): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "wadid",
  };
  const token = githubToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com${path}`, { headers });
  if (!res.ok) {
    const body = await res.text();
    let hint = "";
    if (res.status === 404) hint = " (not found, or a private repo without GITHUB_TOKEN / gh auth)";
    if (res.status === 403 || res.status === 429) hint = " (rate limited? set GITHUB_TOKEN or log in with gh)";
    throw new Error(`GitHub API ${path} failed: ${res.status}${hint}\n${body.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}
