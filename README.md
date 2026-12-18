# wadid: "What did you do??"

AI agents write huge diffs. wadid turns a GitHub commit or PR into an interactive map of
**where the change touched the codebase**, so you can see its shape before you read any code.

**Docs and example reports: https://gilhwang.github.io/wadid/** (every HTML page in [docs/](docs/),
served by GitHub Pages)

Status: **M1, file-level change map.** See [docs/PLAN_wadid.md](docs/PLAN_wadid.md) and
[docs/PROGRESS_REPORT_wadid.md](docs/PROGRESS_REPORT_wadid.md).

## Install (Linux x64)

```bash
curl -fsSL https://raw.githubusercontent.com/gilhwang/wadid/main/install.sh | sh
```

Requires `git` on PATH. Private repos use `GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token`.

## Usage

```bash
wadid https://github.com/pytorch/pytorch/pull/180455     # PR (diffed against its merge base)
wadid https://github.com/owner/repo/commit/<sha>         # commit (diffed against its first parent)
wadid owner/repo@<sha>                                   # short forms
wadid owner/repo#<pr>

wadid analyze <input> -o out/    # just write out/graph.json
wadid render out/                # graph.json -> self-contained HTML
```

The output is one self-contained HTML file (works offline, easy to attach) plus `graph.json`.
Clones are blobless and shallow, cached under `~/.cache/wadid`: a pytorch PR takes about 1 s and
about 1 MB of disk on a cold cache.

In the viewer:

- Boxes are top-level directories (System), then directories (Module), then files.
  Color is the change type, size is lines changed (log scale), and the bottom bar shows the
  added/modified/deleted mix inside a box.
- Click a box to open it. Single-path chains open together. Double-click an open box to close it.
  The breadcrumb and the System / Module / File buttons zoom back out.
- Only changed nodes are shown. Unchanged siblings sit behind `+N more`; click to reveal them,
  or turn on **Full codebase**.
- Generated and vendored files are hidden by default. Tests and docs can be hidden too.

## Development

```bash
npm install
npm run dev -- <input> [--no-open]   # run from source
npm test                             # unit tests
npm run typecheck
npm run build                        # dist/wadid, a standalone Linux binary
```

Releases: push a `v*` tag, and `.github/workflows/release.yml` publishes `wadid-linux-x64`.
