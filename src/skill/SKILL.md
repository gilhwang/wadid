---
name: wadid
description: Teach what a GitHub commit or pull request does, as an interactive change map and a guided tour with AI insights (what behavior changed, how the pieces fit, what is worth knowing). Use when the user asks "what did you do?", wants to understand, learn or visualize a commit or PR, or runs /wadid with a GitHub commit or PR link.
---

# wadid: "What did you do??"

`wadid` turns a GitHub commit or PR into one self-contained HTML report: a map of where the change touched the codebase, and a guided tour that walks through it step by step in dependency order. wadid itself is deterministic and never calls a model. **You** add the insights: you read its input bundle, write `enrichment.json`, and wadid checks it against the code and renders it.

wadid is a **learning tool, not a review tool**. The reader wants to understand what the change does and how it works, well enough to explain it or work on that code next. Teach; don't judge. Don't grade the change, suggest fixes or list defects.

## 1. Run it

The input must be on GitHub: `https://github.com/o/r/commit/<sha>`, `https://github.com/o/r/pull/<n>`, `o/r@<sha>` or `o/r#<n>`. If the user means a local commit that isn't pushed, say that wadid needs it on GitHub, and offer to push it to a branch first. Don't push without their OK.

```bash
wadid analyze <input> -o <dir>        # graph.json with the map and the tour (deterministic)
wadid summary <dir>                   # the input bundle, part 1 (says how many parts there are)
wadid summary <dir> --part 2          # further parts, if any
wadid summary <dir> --template > <dir>/enrichment.json   # optional: a skeleton with every step id
```

Pick `<dir>` under the current project's scratch or temp area unless the user names one. If `wadid` isn't on PATH, tell the user how to install it (`curl -fsSL https://raw.githubusercontent.com/gilhwang/wadid/main/install.sh | sh`).

## 2. Read the bundle

It has the change (title, PR description or commit message, stats), the **tour outline** (step ids in reading order), the **unchanged code the change builds on** (node ids), and then each step: the deterministic facts (calls added or dropped, callers, the code's own comment), context outside the change, tests that call it, and the code. Code lines are numbered: `H<n>` is head-side line n (added `+` or unchanged), `B<n>` is base-side line n (removed `-`).

If you made this change yourself in this session, you know why you made it. Use that: it is the best evidence of intent there is (source `"session"`).

## 3. Write insights, not an inventory

The tour already lists what was added, changed and removed. Add what the graph can't see, so the reader understands the change:

- **Behavior change.** What does the code do now that it didn't before (or no longer does)? Before → after, in terms of inputs, outputs, errors and side effects. Not "adds function X" and not a line-by-line paraphrase.
- **How it connects.** Where this step fits in the story: what it builds on (earlier steps) and what uses it (later steps). Refer to steps as "step N".
- **Intent.** Why the change exists, backed by a quote from the PR description, commit message, a code comment, or your own session.
- **Worth knowing** (`flags` in the file). Behavior a reader could easily miss or misread in the code: a fallback that runs silently, an error caught and turned into a warning, a path that differs by platform, a precondition or side effect that isn't obvious, a change outside the stated intent. Say what happens and why it matters for understanding the code, not whether it is good. Use `"warn"` (shown as ⚠) for behavior that would surprise someone using or changing this code, and `"info"` for the rest. No judgments, fixes or generic advice. Zero is a fine answer.
- **Chapters.** Group the tour into 2–6 chapters a reader can hold in their head ("The kernel", "Registering the op", "Tests").
- **Collapse.** Mark mechanical steps (signature updates at call sites, renames, formatting, regenerated files) with `"collapse": true` so the viewer folds them together.
- **One-liners on the map** (`nodes`). For the changed files and functions, and the folders above them: what changed there. For the **unchanged code the change builds on** (the bundle lists it, and each step's "Outside the change" gives node ids): what it is and does, so the reader knows the existing pieces the change relies on. Pick the ones a reader needs, not all of them.

Write plainly and briefly: a purpose of one or two sentences, 1–4 behavior bullets per step. Explain domain terms once, in the glossary. Skip trivial steps entirely: leave them out of `steps` and the template text stays.

## 4. `enrichment.json`

```jsonc
{
  "version": 1,
  "for": { "commit": "<from the bundle>", "tour": "<from the bundle>" },
  "by": "Claude Code (<your model>)",
  "intent": { "text": "Why this change exists, in 1–3 sentences.",
              "evidence": [{ "source": "pr" | "commit" | "comment" | "session", "quote": "exact words" }] },
  "glossary": [{ "term": "MKLDNN", "text": "Intel's (now oneDNN) library of fast CPU kernels." }],
  "chapters": [{ "title": "The kernel", "intro": "One or two sentences.", "steps": ["<step id>", "…"] }],
  "steps": {
    "<step id>": {
      "title": "The main point, as a short sentence",
      "purpose": "What it is for and where it fits (refer to other steps as step N).",
      "behavior": [{ "text": "What it now does.", "cites": [{ "path": "<file>", "side": "head", "lines": [3867, 3876] }] }],
      "flags": [{ "level": "warn" | "info", "text": "What happens, and why it is worth knowing.", "cites": [ … ] }],
      "tests": "Which tests exercise it, and what they show about how it is meant to be used.",
      "collapse": false
    }
  },
  "nodes": { "<node id, e.g. file:… or mod:… or sym:…>": { "summary": "One line: what changed here (or, for unchanged code, what it is)." } },
  "flags": [{ "level": "warn", "text": "Something worth knowing that spans several steps.", "nodes": ["<node id>"] }],
  "recap": "The whole change in a few sentences, for someone who just finished the tour."
}
```

Rules wadid enforces (it drops what breaks them and prints a report):

- `for` must match the bundle exactly. If you re-run `analyze`, re-read the summary.
- Step and node ids must be ones the bundle shows. Node ids are the step ids that start with `sym:` or `file:`, their folders as `mod:<dir>` or `sys:<top-level dir>`, and the ids of the unchanged code the bundle lists.
- **Every behavior bullet and every step flag needs at least one citation** whose lines appear in *that step's* code (`H` lines with `"side": "head"`, `B` lines with `"side": "base"`). Uncited claims are dropped.
- Intent quotes must appear word for word in the PR description or commit message (`pr` / `commit`) or in the diff (`comment`). Otherwise the intent is shown as a guess.
- Chapters must list **every** step from the outline except the overview and recap, exactly once, in outline order. Otherwise all chapters are dropped.
- Length limits: title 100 characters, purpose 500, each bullet or flag 360, up to 6 bullets and 4 flags per step, recap 1500.

## 5. Render and report

```bash
wadid render <dir> --enrich <dir>/enrichment.json
```

Read the report it prints. If it dropped things you care about (usually a citation outside the step's code), fix `enrichment.json` and render again. Then open the HTML file it printed for the user (`xdg-open`, `wslview` or `open`), and tell them in a few lines: what the change does, how the tour is organized, and the ⚠ things worth knowing. Mention the **Start Guided Tour** button, and that each step's **Show on map** shows where it sits.

## For big changes

The bundle comes in parts. Work part by part: write the step entries for one part, keep a one-line note per step for yourself, then move on, so later steps can refer back. Write the intent, chapters, flags and recap last, from those notes. You may hand whole chapters to subagents, giving each the bundle part and the step ids it owns; merge their `steps` entries into one file.
