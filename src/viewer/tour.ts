// The guided tour page (#tour/N): the change told one step at a time, in the order tour.ts chose.
// Each step leads with its main point, then what it does, then the code. Left and right arrows
// (or the buttons) move between steps, and the step number stays in the URL.
//
// With AI insights (M4, enrich.ts) the step text comes from the agent: behavior bullets and flags
// that highlight the code lines they cite, chapters, and mechanical steps folded into one page.
// The deterministic facts stay one click away.

import { excerpt, type ExLine } from "../excerpt.ts";
import type { PackedGraph } from "../pack.ts";
import type { Chapter, Cite, Status, TourCode, TourStep } from "../types.ts";
import { openPage, tabName } from "./link.ts";

// The tour needs only metadata, changed nodes and hunks, so the edges and unchanged files are
// never unpacked.
const graph = JSON.parse(document.getElementById("wadid-graph")!.textContent!) as PackedGraph;
const { meta } = graph;
const steps: TourStep[] = graph.tour?.steps ?? [];
const fileNodes = new Map(graph.nodes.filter((n) => n.kind === "file").map((n) => [n.path, n]));
const ai = graph.ai;
const chapters: Chapter[] = ai?.chapters ?? [];
const chapterOf = new Map<string, number>(); // step id -> chapter index
chapters.forEach((c, i) => c.steps.forEach((id) => chapterOf.set(id, i)));

// Pages: one per step, except that consecutive steps the AI marked "collapse" (in one chapter)
// share a page. first/last are 1-based step numbers.
interface Page {
  first: number;
  last: number;
}
const pages: Page[] = [];
steps.forEach((s, i) => {
  const prev = pages.at(-1);
  const prevStep = prev ? steps[prev.last - 1]! : null;
  if (prev && s.ai?.collapse && prevStep?.ai?.collapse && chapterOf.get(s.id) === chapterOf.get(prevStep.id)) prev.last = i + 1;
  else pages.push({ first: i + 1, last: i + 1 });
});
const pageOf = (step: number) => Math.max(0, pages.findIndex((p) => step >= p.first && step <= p.last));

const CODE_PREVIEW = 80; // lines shown before "Show all"
const STATUS_LABEL: Record<Status, string> = { added: "Added", modified: "Modified", renamed: "Renamed", deleted: "Deleted", unchanged: "Unchanged" };
const PILL: Record<Status, string> = { added: "A", modified: "M", renamed: "R", deleted: "D", unchanged: "U" };
const KIND_LABEL: Record<TourStep["kind"], string> = { overview: "Overview", symbol: "", file: "File", rest: "Top of file", group: "Files", recap: "Recap" };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (n: number) => n.toLocaleString("en-US");

// Step text is plain, with `code` spans and "step N" references, which become links.
function rich(s: string): string {
  return esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\bstep (\d+)\b/g, (m, n: string) => (Number(n) >= 1 && Number(n) <= steps.length ? `<a href="#tour/${n}" data-go="${n}">${m}</a>` : m));
}

const SOURCE_LABEL: Record<string, string> = { pr: "PR description", commit: "commit message", comment: "code comment", session: "the author's session" };

// ---------- page ----------

document.title = `Guided tour · ${meta.repo} ${meta.source.kind === "pr" ? `#${meta.source.number}` : meta.commit.slice(0, 7)}`;
document.body.className = "tour";
document.body.innerHTML = `
<header class="band">
  <div class="top">
    <span id="ref"></span>
    <a class="back" id="maplink" href="">Open the change map</a>
    <div class="seg" role="group" aria-label="Theme">
      <button data-theme-choice="auto" title="Follow the system theme">Auto</button><button data-theme-choice="light">Light</button><button data-theme-choice="dark">Dark</button>
    </div>
  </div>
  <p class="kick">Guided tour</p>
  <h1 id="title"></h1>
  <div class="progress"><span id="count"></span><div class="track" aria-hidden="true"><i id="fill"></i></div><span class="keys">or use the <kbd>←</kbd> <kbd>→</kbd> keys</span></div>
</header>
<main class="tmain">
  <article class="step" id="step" aria-live="polite"></article>
</main>
<nav class="tnav" aria-label="Tour steps">
  <button id="prev" class="arrow" aria-label="Previous step" title="Previous step (←)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
  <button id="next" class="arrow primary" aria-label="Next step" title="Next step (→)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
</nav>`;

const ref = meta.source.kind === "pr" ? `PR #${meta.source.number}` : `commit ${meta.commit.slice(0, 7)}`;
document.getElementById("ref")!.innerHTML =
  `<a href="https://github.com/${esc(meta.repo)}" target="_blank" rel="noopener">${esc(meta.repo)}</a> · <a href="${esc(meta.source.url)}" target="_blank" rel="noopener">${esc(ref)}</a>`;
(document.getElementById("maplink") as HTMLAnchorElement).href = "#map";
document.getElementById("maplink")!.dataset.map = "";
window.name = tabName("tour", meta.commit);
const h1 = document.getElementById("title")!;
h1.textContent = meta.message.split("\n")[0]!;
h1.title = meta.message;

// ---------- code ----------

function diffLink(c: TourCode, ex: ExLine[]): string | null {
  const f = fileNodes.get(c.path);
  if (!f?.diffAnchor) return null;
  const first = ex.find((l) => l.t === "+" || l.t === "-");
  const anchor = f.diffAnchor + (first ? (first.t === "+" ? `R${first.new}` : `L${first.old}`) : "");
  return meta.source.kind === "pr" ? `${meta.source.url}/files#${anchor}` : `${meta.source.url}#${anchor}`;
}

function lineHtml(l: ExLine): string {
  // git's hunk label names the function at the hunk's start, which may not be this step's, so
  // the marker gives the line number instead.
  if (l.t === "gap") return `<div class="gap"><span>⋯</span><span>line ${l.new ?? l.old}</span></div>`;
  const cls = l.t === "+" ? "la" : l.t === "-" ? "ld" : "lc";
  const sign = l.t === "\\" ? "" : l.t;
  // Head and base line numbers, for highlighting the lines an AI claim cites.
  const at = `${l.t !== "-" && l.new ? ` data-h="${l.new}"` : ""}${l.t !== "+" && l.old ? ` data-b="${l.old}"` : ""}`;
  return `<div class="${cls}"${at}><i>${l.old ?? ""}</i><i>${l.new ?? ""}</i><b>${sign}</b><code>${esc(l.text)}</code></div>`;
}

function codeBlock(c: TourCode, i: number, stepNo: number): string {
  const d = graph.hunks?.[c.path];
  const ex = d ? excerpt(d.hunks, c) : [];
  const lines = ex;
  const link = diffLink(c, ex);
  const head = `<div class="cbh"><span>${esc(c.label ?? c.path)}</span>${c.label ? `<code>${esc(c.path)}</code>` : ""}${link ? `<a href="${link}" target="_blank" rel="noopener">View on GitHub</a>` : ""}</div>`;
  if (!lines.length) {
    const why = fileNodes.get(c.path)?.binary ? "Binary file: no text diff." : "No diff is embedded for this part (it may have been cut short).";
    return `<figure class="cb">${head}<p class="sm none">${why}</p></figure>`;
  }
  const shown = lines.slice(0, CODE_PREVIEW).map(lineHtml).join("");
  const more = lines.length > CODE_PREVIEW ? `<button class="more" data-more="${stepNo}:${i}">Show all ${fmt(lines.length)} lines</button>` : "";
  const cut = d?.truncated ? `<p class="sm">The embedded diff of this file was cut short. See the full diff on GitHub.</p>` : "";
  return `<figure class="cb">${head}<div class="diff tdiff" data-block="${stepNo}:${i}" data-path="${esc(c.path)}">${shown}</div>${more}${cut}</figure>`;
}

// ---------- steps ----------

let current = 0; // page index

function stepFromHash(): number {
  const m = location.hash.match(/^#tour\/(\d+)/);
  return m ? Math.min(Math.max(1, Number(m[1])), Math.max(1, steps.length)) : 1;
}

const citeText = (c: Cite) => `${c.side === "base" ? "old " : ""}line${c.lines[0] === c.lines[1] ? ` ${c.lines[0]}` : `s ${c.lines[0]}–${c.lines[1]}`}`;
const citeAttr = (cites: Cite[] | undefined, stepNo: number) => (cites?.length ? ` data-cites="${esc(JSON.stringify(cites))}" data-step="${stepNo}"` : "");
const citeChips = (cites: Cite[] | undefined) => (cites?.length ? ` <span class="cites">${cites.map((c) => `<span>${esc(citeText(c))}</span>`).join("")}</span>` : "");

// The step's meta line, with "Show on map": the map (in its own tab) reveals and marks the step's
// code, so the reader sees where it sits and what it touches.
function header(s: TourStep, stepNo: number): string {
  const isEnd = s.kind === "overview" || s.kind === "recap";
  let h = `<div class="sk">`;
  if (!isEnd) h += `<span class="pill p${PILL[s.status]}">${STATUS_LABEL[s.status]}</span>`;
  if (s.kind !== "symbol") h += `<span>${KIND_LABEL[s.kind]}</span>`;
  if (s.path) h += `<span class="sp">${esc(s.path)}</span>`;
  if (!isEnd && (s.added || s.deleted)) h += `<span><span class="plus">+${fmt(s.added)}</span> <span class="minus">−${fmt(s.deleted)}</span></span>`;
  if (!isEnd && s.nodes.length) h += `<a class="onmap" href="#map/${stepNo}" data-map="${stepNo}" title="Open the change map at this step">Show on map</a>`;
  return h + `</div>`;
}

const factsList = (s: TourStep) => (s.details.length ? `<ul>${s.details.map((d) => `<li>${rich(d)}</li>`).join("")}</ul>` : "");

// The body of one step: main point, what it does, flags, code.
function stepBody(s: TourStep, stepNo: number, folded = false): string {
  const a = s.ai;
  const h2 = folded ? "" : `<h2>${rich(a?.title ?? s.title)}</h2>`;
  let h = `<section class="point">${h2}<p class="purpose">${rich(a?.purpose ?? s.purpose)}</p></section>`;
  if (a?.behavior?.length) {
    h += `<section class="what"><h3>What it does</h3><ul class="claims">${a.behavior.map((c) => `<li${citeAttr(c.cites, stepNo)}>${rich(c.text)}${citeChips(c.cites)}</li>`).join("")}</ul></section>`;
  } else if (s.details.length) {
    h += `<section class="what"><h3>What it does</h3>${factsList(s)}</section>`;
  }
  if (a?.flags?.length) {
    h += `<section class="flags">${a.flags.map((f) => `<div class="flag ${f.level}"${citeAttr(f.cites, stepNo)}><b>${f.level === "warn" ? "⚠ Worth knowing" : "ℹ Note"}</b> ${rich(f.text)}${citeChips(f.cites)}</div>`).join("")}</section>`;
  }
  if (a?.tests) h += `<p class="tests"><b>Tests:</b> ${rich(a.tests)}</p>`;
  if (a && (a.title || a.purpose || a.behavior?.length) && (s.details.length || s.purpose)) {
    h += `<details class="facts"><summary>Facts from the graph</summary><p>${rich(s.purpose)}</p>${factsList(s)}</details>`;
  }
  if (s.code.length) h += `<section class="code"><h3>Code</h3>${s.code.map((c, i) => codeBlock(c, i, stepNo)).join("")}</section>`;
  return h;
}

function overviewBody(s: TourStep): string {
  if (!ai || (!ai.intent && !ai.glossary && !chapters.length)) return stepBody(s, 1);
  let h = `<section class="point"><h2>${rich(s.title)}</h2>`;
  if (ai.intent) {
    h += `<p class="purpose">${ai.intent.guess ? `<span class="guess" title="No quote from the PR, commit or code confirmed this">Appears to:</span> ` : ""}${rich(ai.intent.text)}</p>`;
    for (const ev of ai.intent.evidence) h += `<blockquote class="ev"><p>“${rich(ev.quote)}”</p><cite>— ${SOURCE_LABEL[ev.source] ?? ev.source}</cite></blockquote>`;
  } else {
    h += `<p class="purpose">${rich(s.purpose)}</p>`;
  }
  h += `</section>`;
  if (chapters.length) {
    const idx = new Map(steps.map((x, i) => [x.id, i + 1]));
    h += `<section class="what"><h3>The tour in ${chapters.length} chapters</h3><ol class="chapters">${chapters
      .map((c) => {
        const a = idx.get(c.steps[0]!)!;
        const b = idx.get(c.steps.at(-1)!)!;
        return `<li><a href="#tour/${a}" data-go="${a}">${esc(c.title)}</a> <span class="sm">step${a === b ? ` ${a}` : `s ${a}–${b}`}</span>${c.intro ? `<br><span class="ci">${rich(c.intro)}</span>` : ""}</li>`;
      })
      .join("")}</ol></section>`;
  }
  if (ai.glossary?.length) h += `<section class="what"><h3>Terms</h3><dl class="gloss">${ai.glossary.map((g) => `<dt>${rich(g.term)}</dt><dd>${rich(g.text)}</dd>`).join("")}</dl></section>`;
  const warns = [...(ai.flags ?? []), ...steps.flatMap((x) => x.ai?.flags ?? [])].filter((f) => f.level === "warn").length;
  if (warns) h += `<p class="sm">${warns} surprising ${warns === 1 ? "detail is" : "details are"} marked ⚠ Worth knowing along the way.</p>`;
  h += `<section class="what"><h3>How this tour works</h3>${factsList(s)}</section>`;
  return h;
}

function recapBody(s: TourStep): string {
  if (!ai || (!ai.recap && !ai.flags?.length)) return stepBody(s, steps.length);
  let h = `<section class="point"><h2>${rich(s.title)}</h2>`;
  if (ai.recap) h += ai.recap.split(/\n\s*\n/).map((p) => `<p class="purpose">${rich(p)}</p>`).join("");
  h += `</section>`;
  if (ai.flags?.length) {
    h += `<section class="flags"><h3>Across the change</h3>${ai.flags.map((f) => `<div class="flag ${f.level}"><b>${f.level === "warn" ? "⚠ Worth knowing" : "ℹ Note"}</b> ${rich(f.text)}</div>`).join("")}</section>`;
  }
  h += `<section class="what"><h3>${rich(s.purpose)}</h3>${s.details.length ? `<ul class="recap">${s.details.map((d) => `<li>${rich(d)}</li>`).join("")}</ul>` : ""}</section>`;
  return h;
}

// Several mechanical steps on one page: a line each, code on demand.
function collapsedBody(p: Page): string {
  const n = p.last - p.first + 1;
  let h = `<section class="point"><h2>${n} mechanical steps</h2><p class="purpose">Small, repetitive changes, folded together. Open one to see its code.</p></section><div class="folded">`;
  for (let i = p.first; i <= p.last; i++) {
    const s = steps[i - 1]!;
    h += `<details class="fold" id="step-${i}"><summary><span class="sm">Step ${i}</span> ${rich(s.ai?.title ?? s.title)}</summary>${header(s, i)}${stepBody(s, i, true)}</details>`;
  }
  return h + `</div>`;
}

function renderStep() {
  const p = pages[current];
  const el = document.getElementById("step")!;
  const total = steps.length;
  document.getElementById("count")!.textContent = !p ? "No steps" : p.first === p.last ? `Step ${p.first} of ${total}` : `Steps ${p.first}–${p.last} of ${total}`;
  (document.getElementById("fill") as HTMLElement).style.width = `${p ? (p.last / total) * 100 : 0}%`;
  (document.getElementById("prev") as HTMLButtonElement).disabled = current <= 0;
  (document.getElementById("next") as HTMLButtonElement).disabled = current >= pages.length - 1;
  if (!p) {
    el.innerHTML = `<p>This graph has no tour. Re-run <code>wadid render</code> to build one.</p>`;
    return;
  }
  const s = steps[p.first - 1]!;
  let h = "";
  // Chapter: a heading on every page, the intro on its first page.
  const ch = chapterOf.get(s.id);
  if (ch !== undefined) {
    const c = chapters[ch]!;
    const opens = c.steps[0] === s.id;
    h += `<div class="chap${opens ? " opens" : ""}"><span>Chapter ${ch + 1} of ${chapters.length}</span> <b>${esc(c.title)}</b>${opens && c.intro ? `<p>${rich(c.intro)}</p>` : ""}</div>`;
  }
  if (p.first !== p.last) h += collapsedBody(p);
  else {
    h += header(s, p.first);
    h += s.kind === "overview" ? overviewBody(s) : s.kind === "recap" ? recapBody(s) : stepBody(s, p.first);
  }
  if (s.kind === "overview" && pages.length > 1) h += `<p class="start"><button class="primary" data-go="${pages[1]!.first}">Start with step ${pages[1]!.first} <span aria-hidden="true">→</span></button></p>`;
  if (s.kind === "recap") h += `<p class="start"><a class="back" href="#map" data-map="">Explore the change map</a> <button data-go="1">Back to the start</button></p>`;
  el.innerHTML = h;
}

// Chapter boundaries on the progress bar.
function renderTicks() {
  const track = document.querySelector(".track")!;
  const idx = new Map(steps.map((x, i) => [x.id, i]));
  for (const c of chapters.slice(1)) {
    const t = document.createElement("b");
    t.className = "tick";
    t.style.left = `${(idx.get(c.steps[0]!)! / steps.length) * 100}%`;
    t.title = c.title;
    track.append(t);
  }
}

function go(step: number) {
  step = Math.min(Math.max(1, step), Math.max(1, steps.length));
  const page = pageOf(step);
  const same = page === current && document.getElementById("step")!.childElementCount;
  current = page;
  history.replaceState(null, "", `#tour/${step}`);
  if (!same) {
    renderStep();
    window.scrollTo({ top: 0 });
    document.getElementById("step")!.focus({ preventScroll: true });
  }
  // A link to a step inside a folded page opens that step.
  if (pages[current] && pages[current]!.first !== pages[current]!.last && step !== pages[current]!.first) {
    const d = document.getElementById(`step-${step}`) as HTMLDetailsElement | null;
    if (d) {
      d.open = true;
      d.scrollIntoView({ block: "start" });
    }
  }
}
const goPage = (page: number) => go(pages[Math.min(Math.max(0, page), pages.length - 1)]?.first ?? 1);

// Hovering a claim or flag highlights the lines it cites; clicking scrolls to them.
function citedLines(el: HTMLElement): HTMLElement[] {
  const cites = JSON.parse(el.dataset.cites!) as Cite[];
  const stepNo = el.dataset.step!;
  const out: HTMLElement[] = [];
  for (const c of cites) {
    for (const block of document.querySelectorAll<HTMLElement>(`[data-block^="${stepNo}:"]`)) {
      if (block.dataset.path !== c.path) continue;
      for (const line of block.querySelectorAll<HTMLElement>(c.side === "head" ? "[data-h]" : "[data-b]")) {
        const n = Number(c.side === "head" ? line.dataset.h : line.dataset.b);
        if (n >= c.lines[0] && n <= c.lines[1]) out.push(line);
      }
    }
  }
  return out;
}
function expandBlocks(stepNo: string) {
  for (const more of document.querySelectorAll<HTMLElement>(`[data-more^="${stepNo}:"]`)) more.click();
}
document.body.addEventListener("mouseover", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-cites]");
  for (const l of document.querySelectorAll(".hl")) l.classList.remove("hl");
  if (el) for (const l of citedLines(el)) l.classList.add("hl");
});

document.getElementById("prev")!.addEventListener("click", () => goPage(current - 1));
document.getElementById("next")!.addEventListener("click", () => goPage(current + 1));
document.body.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  // Links to the map open it in its own tab (a plain click; a middle-click opens a new one).
  const toMap = t.closest<HTMLElement>("[data-map]");
  if (toMap) {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    openPage("map", meta.commit, toMap.dataset.map ? `#map/${toMap.dataset.map}` : "#map");
    return;
  }
  const goTo = t.closest<HTMLElement>("[data-go]");
  if (goTo) {
    e.preventDefault();
    go(Number(goTo.dataset.go));
    return;
  }
  const more = t.closest<HTMLElement>("[data-more]");
  if (more) {
    const [stepNo, i] = more.dataset.more!.split(":").map(Number) as [number, number];
    const c = steps[stepNo - 1]!.code[i]!;
    const d = graph.hunks?.[c.path];
    const ex = d ? excerpt(d.hunks, c) : [];
    document.querySelector(`[data-block="${stepNo}:${i}"]`)!.innerHTML = ex.map(lineHtml).join("");
    more.remove();
    return;
  }
  const claim = t.closest<HTMLElement>("[data-cites]");
  if (claim) {
    expandBlocks(claim.dataset.step!); // the cited lines may sit past the preview
    const lines = citedLines(claim);
    for (const l of lines) l.classList.add("hl");
    lines[0]?.scrollIntoView({ behavior: "smooth", block: "center" });
  }
});
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select")) return;
  if (e.key === "ArrowRight") goPage(current + 1);
  else if (e.key === "ArrowLeft") goPage(current - 1);
  else if (e.key === "Home") goPage(0);
  else if (e.key === "End") goPage(pages.length - 1);
  else return;
  e.preventDefault();
});
window.addEventListener("hashchange", () => {
  if (pageOf(stepFromHash()) !== current) go(stepFromHash());
});

// ---------- theme (shared with the map through localStorage) ----------

type Theme = "auto" | "light" | "dark";
const THEME_KEY = "wadid-theme";
function applyTheme(theme: Theme) {
  if (theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-theme-choice]")) b.setAttribute("aria-pressed", String(b.dataset.themeChoice === theme));
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // storage unavailable
  }
}
let saved: Theme = "auto";
try {
  const t = localStorage.getItem(THEME_KEY);
  if (t === "light" || t === "dark") saved = t;
} catch {
  // ignore
}
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-theme-choice]")) b.addEventListener("click", () => applyTheme(b.dataset.themeChoice as Theme));
applyTheme(saved);

// ---------- boot ----------

document.getElementById("step")!.tabIndex = -1;
renderTicks();
current = -1;
go(stepFromHash());

// Debug/test handle.
(window as unknown as { wadidTour: object }).wadidTour = { steps, pages, go, current: () => current };
