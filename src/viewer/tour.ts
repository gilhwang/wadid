// The guided tour page (#tour/N): the change told one step at a time, in the order tour.ts chose.
// Each step leads with its main point, then what it does, then the code. Left and right arrows
// (or the buttons) move between steps, and the step number stays in the URL.

import { excerpt, type ExLine } from "../excerpt.ts";
import type { PackedGraph } from "../pack.ts";
import type { Status, TourCode, TourStep } from "../types.ts";

// The tour needs only metadata, changed nodes and hunks, so the edges and unchanged files are
// never unpacked.
const graph = JSON.parse(document.getElementById("wadid-graph")!.textContent!) as PackedGraph;
const { meta } = graph;
const steps: TourStep[] = graph.tour?.steps ?? [];
const fileNodes = new Map(graph.nodes.filter((n) => n.kind === "file").map((n) => [n.path, n]));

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
(document.getElementById("maplink") as HTMLAnchorElement).href = location.href.split("#")[0]!;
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
  return `<div class="${cls}"><i>${l.old ?? ""}</i><i>${l.new ?? ""}</i><b>${sign}</b><code>${esc(l.text)}</code></div>`;
}

function codeBlock(c: TourCode, i: number): string {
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
  const more = lines.length > CODE_PREVIEW ? `<button class="more" data-more="${i}">Show all ${fmt(lines.length)} lines</button>` : "";
  const cut = d?.truncated ? `<p class="sm">The embedded diff of this file was cut short. See the full diff on GitHub.</p>` : "";
  return `<figure class="cb">${head}<div class="diff tdiff" data-block="${i}">${shown}</div>${more}${cut}</figure>`;
}

// ---------- steps ----------

let current = 1;

function stepFromHash(): number {
  const m = location.hash.match(/^#tour\/(\d+)/);
  return m ? Math.min(Math.max(1, Number(m[1])), Math.max(1, steps.length)) : 1;
}

function renderStep() {
  const s = steps[current - 1];
  const el = document.getElementById("step")!;
  document.getElementById("count")!.textContent = steps.length ? `Step ${current} of ${steps.length}` : "No steps";
  (document.getElementById("fill") as HTMLElement).style.width = `${steps.length ? (current / steps.length) * 100 : 0}%`;
  (document.getElementById("prev") as HTMLButtonElement).disabled = current <= 1;
  (document.getElementById("next") as HTMLButtonElement).disabled = current >= steps.length;
  if (!s) {
    el.innerHTML = `<p>This graph has no tour. Re-run <code>wadid render</code> to build one.</p>`;
    return;
  }
  const title = s.ai?.title ?? s.title;
  const purpose = s.ai?.purpose ?? s.purpose;
  const details = s.ai?.details ?? s.details;
  const isEnd = s.kind === "overview" || s.kind === "recap";

  let h = `<div class="sk">`;
  if (!isEnd) h += `<span class="pill p${PILL[s.status]}">${STATUS_LABEL[s.status]}</span>`;
  if (s.kind !== "symbol") h += `<span>${KIND_LABEL[s.kind]}</span>`;
  if (s.path) h += `<span class="sp">${esc(s.path)}</span>`;
  if (!isEnd && (s.added || s.deleted)) h += `<span><span class="plus">+${fmt(s.added)}</span> <span class="minus">−${fmt(s.deleted)}</span></span>`;
  h += `</div>`;
  h += `<section class="point"><h2>${rich(title)}</h2><p class="purpose">${rich(purpose)}</p>${s.ai ? `<p class="sm">Text written by AI from the graph.</p>` : ""}</section>`;
  if (details.length) {
    const heading = s.kind === "overview" ? "How this tour works" : s.kind === "recap" ? "" : "What it does";
    const list = `<ul${s.kind === "recap" ? ` class="recap"` : ""}>${details.map((d) => `<li>${rich(d)}</li>`).join("")}</ul>`;
    h += `<section class="what">${heading ? `<h3>${heading}</h3>` : ""}${list}</section>`;
  }
  if (s.code.length) h += `<section class="code"><h3>Code</h3>${s.code.map(codeBlock).join("")}</section>`;
  if (s.kind === "overview" && steps.length > 1) h += `<p class="start"><button class="primary" data-go="2">Start with step 2 <span aria-hidden="true">→</span></button></p>`;
  if (s.kind === "recap") h += `<p class="start"><a class="back" href="${esc(location.href.split("#")[0]!)}">Explore the change map</a> <button data-go="1">Back to the start</button></p>`;
  el.innerHTML = h;
}

function go(n: number) {
  const next = Math.min(Math.max(1, n), Math.max(1, steps.length));
  if (next === current && document.getElementById("step")!.childElementCount) return;
  current = next;
  history.replaceState(null, "", `#tour/${current}`);
  renderStep();
  window.scrollTo({ top: 0 });
  document.getElementById("step")!.focus({ preventScroll: true });
}

document.getElementById("prev")!.addEventListener("click", () => go(current - 1));
document.getElementById("next")!.addEventListener("click", () => go(current + 1));
document.body.addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const goTo = t.closest<HTMLElement>("[data-go]");
  if (goTo) {
    e.preventDefault();
    go(Number(goTo.dataset.go));
    return;
  }
  const more = t.closest<HTMLElement>("[data-more]");
  if (more) {
    const i = Number(more.dataset.more);
    const c = steps[current - 1]!.code[i]!;
    const d = graph.hunks?.[c.path];
    const ex = d ? excerpt(d.hunks, c) : [];
    document.querySelector(`[data-block="${i}"]`)!.innerHTML = ex.map(lineHtml).join("");
    more.remove();
  }
});
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select")) return;
  if (e.key === "ArrowRight") go(current + 1);
  else if (e.key === "ArrowLeft") go(current - 1);
  else if (e.key === "Home") go(1);
  else if (e.key === "End") go(steps.length);
  else return;
  e.preventDefault();
});
window.addEventListener("hashchange", () => {
  if (stepFromHash() !== current) go(stepFromHash());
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
current = stepFromHash();
history.replaceState(null, "", `#tour/${current}`);
renderStep();

// Debug/test handle.
(window as unknown as { wadidTour: object }).wadidTour = { steps, go, current: () => current };
