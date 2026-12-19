# wadid: "What did you do??"

AI agents write huge diffs. wadid turns a GitHub commit or PR into an interactive map of
**where the change touched the codebase**, so you can see its shape before you read any code, and a
guided tour that walks you through it. It is a tool for **learning what a change does**, not for
reviewing it.

**Docs and example reports: https://gilhwang.github.io/wadid/** (every HTML page in [docs/](docs/),
served by GitHub Pages)

Status: **M3, dependency edges and function level.** See [docs/PLAN_wadid.md](docs/PLAN_wadid.md) and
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
wadid summary out/               # the bundle an AI agent reads (see "AI insights" below)
wadid render out/ --enrich out/enrichment.json   # add the agent's checked insights
```

The output is one self-contained HTML file (works offline, easy to attach) plus `graph.json`.
Clones are blobless and shallow, cached under `~/.cache/wadid`. Source files (TS/JS, Python, Go,
C/C++) are fetched once for the dependency map: a pytorch PR takes about 38 s and 58 MB of disk on a
cold cache, and about 15 s after that. `--no-deps` skips this and draws the file-level map only.

In the viewer:

- Boxes are top-level directories (System), then directories (Module), files, and functions and
  classes (Function). Color is the change type, size is lines changed (log scale), and the bottom
  bar shows the added/modified/deleted mix inside a box.
- Arrows are dependencies, re-aggregated to whatever level is visible: imports between files
  (solid), and calls between functions once a file is open (dotted). Green arrows were added, red
  dashed ones removed. Calls are matched by name, so ambiguous ones are drawn faded and marked
  inferred.
- By default the map shows the changed nodes plus their direct neighbors (muted): unchanged code
  that imports, or is imported by, the change. Everything else sits behind `+N more`. Clicking a
  node reveals its own neighbors; **Full codebase** shows everything.
- Click a box to open it. Single-path chains open together. Double-click an open box to close it.
  The breadcrumb and the System / Module / File / Function buttons zoom back out.
- The side panel lists every added and removed dependency (click one to show its arrow), the
  selected node's own dependencies, and, for a file or function, **Open diff** shows its hunks.
- Generated and vendored files are hidden by default. Tests and docs can be hidden too.

**Start Guided Tour** (the green button in the header) opens the change as a step-by-step
walkthrough in a new tab, one step at a time. Move between steps with the arrow keys or the round
← → buttons. The buttons float at the left and right edges and never move, so you can click through
several steps in the same spot.

- Steps follow the dependencies, so new or changed types, helpers and declarations come before the
  code that uses them. Tests and docs come last.
- Each step gives the main point, then what the change does (the calls it adds or drops, who calls
  it, and the code's own leading comment), then the code.
- An overview opens the tour, quoting the PR description or commit body, and a recap closes it.
- The text is built from the graph alone, without AI. The tour is stored in `graph.json` as `tour`.
- **Show on map** on each step opens the map (in its own tab, reused from step to step) with that
  step's code revealed, marked and selected, along with its neighbors. A note in the side panel links
  back to the step.

### AI insights, through your agent

wadid never calls a model and needs no API key. The AI layer comes from the coding agent you
already use. Install the skill once:

```bash
wadid install-skill          # writes ~/.claude/skills/wadid/SKILL.md
```

Then ask Claude Code "what did you do in <commit or PR link>?" or run `/wadid <link>`. The agent:

1. runs `wadid analyze`;
2. reads `wadid summary`, an input bundle in tour order with line-numbered code;
3. writes `enrichment.json`;
4. runs `wadid render --enrich enrichment.json`.

The report then adds:

- **In the tour:**
  - what each step's behavior now is, with the cited code lines highlighted on hover;
  - "worth knowing" notes: behavior that is easy to miss when reading the code;
  - the reason for the change, quoting the PR or commit;
  - chapters, a glossary, and mechanical steps folded together;
  - a recap.
- **On the map:**
  - one-line summaries of what changed, and of the unchanged code the change builds on;
  - ⚠ on code with a surprising "worth knowing" note, and on its folders;
  - the intent under the title.

wadid checks the file before it renders anything:

- Every behavior claim and step note must cite lines inside its own step's code.
- Intent quotes must appear in the PR or commit text, or the intent shows as a guess.
- Chapters must keep the tour order.
- The file must match this exact commit and tour.

Anything that fails is dropped and listed. The deterministic facts stay one click away, under "Facts from the
graph". Example: [docs/example/wadid-b050bbc.html](docs/example/wadid-b050bbc.html), made
from [its enrichment](docs/example/wadid-b050bbc.enrichment.json).

Languages with edges and functions: TypeScript/JavaScript, Python, Go and C/C++. Other files still
show up at file level.

## Development

```bash
npm install
npm run dev -- <input> [--no-open]   # run from source
npm test                             # unit tests
npm run typecheck
npm run build                        # dist/wadid, a standalone Linux binary
```

Releases: push a `v*` tag, and `.github/workflows/release.yml` publishes `wadid-linux-x64`.
