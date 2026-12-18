// Path-based noise classification. Tagged files are kept, so the viewer can hide them.
// M5 adds .gitattributes (linguist-generated / linguist-vendored) on top of these rules.

import type { Tag } from "./types.ts";

const RULES: [Tag, RegExp][] = [
  ["vendor", /(^|\/)(vendor|third_party|third-party|thirdparty|node_modules|external)\//],
  [
    "generated",
    /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock)$|\.min\.(js|css)$|\.(snap|pb\.go)$|_pb2(_grpc)?\.pyi?$|(^|\/)__snapshots__\/|(^|\/)(dist|generated|__generated__)\//,
  ],
  [
    "test",
    /(^|\/)(tests?|__tests__|testing|spec|e2e)\/|(^|\/)test_[^/]*\.py$|_test\.(py|go)$|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)conftest\.py$/,
  ],
  ["docs", /(^|\/)(docs?|documentation)\/|\.(md|mdx|rst|adoc)$/i],
];

export function tagsFor(path: string): Tag[] {
  return RULES.filter(([, re]) => re.test(path)).map(([tag]) => tag);
}
