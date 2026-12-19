// The map and the tour are two pages of one HTML file, each in its own tab. Links between them
// go to one named tab per page and report, so jumping back and forth doesn't pile up tabs. Each
// page names its own tab, so the tab that opened the other can be found again (where the browser
// allows it; otherwise the first jump opens a new tab and later jumps reuse that one).

export type Page = "map" | "tour";

export const tabName = (page: Page, commit: string) => `wadid-${page}-${commit.slice(0, 12)}`;

// Opens `hash` (e.g. "#map/5" or "#tour/3") of this file in the page's tab. A tab that is already
// open on this file gets only a hash change, so it keeps its state instead of reloading.
export function openPage(page: Page, commit: string, hash: string) {
  const url = location.href.split("#")[0]! + hash;
  const w = window.open(url, tabName(page, commit));
  w?.focus();
}
