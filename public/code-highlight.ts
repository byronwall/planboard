// Syntax colors for fenced code blocks in rendered Markdown.
//
// markdown.js stays plain (the server and lint import it), so colors are added here: a MutationObserver finds every
// `.markdown-code` block as it lands in the page and colors its `<pre><code>` with the vendored highlight.js, loaded on
// the first block. A fence's language picks the grammar (aliases such as `ts`, `py` and `sh` work); an unlabeled fence
// is colored only when one common language clearly fits, so prose, trees and Slack drafts stay plain. A diff fence
// keeps its line colors and word marks, and the code in it is colored by a guess from its added and context lines (a
// diff is usually a small excerpt, so the bar is lower) unless the fence names one (```diff python). If the highlighter fails to load every block stays as it was.
import { codeBlock, diffLines } from "./markdown.ts";

export type Highlighter = {
  getLanguage(name: string): unknown;
  highlightAuto(source: string, languages: string[]): { relevance: number; language?: string };
  highlight(source: string, options: { language: string; ignoreIllegals: boolean }): { value: string };
};

const PLAIN = /^(text|txt|plain|plaintext|tree|draft)$/i;
const DIFF = /^(diff|patch)$/i;
const GUESSES = ["typescript", "javascript", "python", "json", "sql", "bash", "yaml", "go", "rust", "java", "css", "xml"];
const MIN_RELEVANCE = 6;
const MIN_DIFF_RELEVANCE = 4;

// The grammar for a fence, or "" for none: its own language when the highlighter knows it, else a confident guess.
// `grammar` is the language a diff fence names for its code (```diff python).
export function blockLanguage(highlighter: Highlighter, language: string, text: string, grammar = "") {
  if (PLAIN.test(language)) return "";
  if (DIFF.test(language)) {
    if (grammar) return highlighter.getLanguage(grammar) ? grammar : "";
    const lines: { kind: string; text: string }[] = diffLines(text.split("\n"));
    const code = lines.filter((line) => line.kind === "add" || line.kind === "ctx").map((line) => line.text).join("\n");
    return guess(highlighter, code, MIN_DIFF_RELEVANCE);
  }
  if (language) return highlighter.getLanguage(language) ? language : "";
  return guess(highlighter, text, MIN_RELEVANCE);
}
const guess = (highlighter: Highlighter, text: string, min: number) => {
  const best = highlighter.highlightAuto(text, GUESSES);
  return best.relevance >= min ? best.language || "" : "";
};

// highlight.js output can open a span on one line and close it lines later; close and reopen it at every line break.
export function splitHighlightedLines(html: string) {
  const open: string[] = [];
  return html.split("\n").map((line) => {
    const prefix = open.join("");
    for (const tag of line.match(/<span[^>]*>|<\/span>/g) || []) tag === "</span>" ? open.pop() : open.push(tag);
    return prefix + line + "</span>".repeat(open.length);
  });
}

let highlighter: Highlighter | null = null;
let load: Promise<void> | null = null;
const pending = new Set<HTMLElement>();

function colorize(block: HTMLElement, highlighter: Highlighter) {
  const pre = block.querySelector(":scope > pre");
  const code = pre?.querySelector<HTMLElement>(":scope > code");
  if (!code || code.dataset.highlighted) return;
  code.dataset.highlighted = "1";
  const fence = block.dataset.codeLanguage || "";
  const diff = DIFF.test(fence);
  const text = diff ? block.dataset.codeSource ?? "" : code.textContent;
  const language = blockLanguage(highlighter, fence, text, block.dataset.codeGrammar || "");
  if (!language) return;
  const highlight = (source: string) => highlighter.highlight(source, { language, ignoreIllegals: true }).value;
  if (!diff) { code.innerHTML = highlight(text); return; }
  const colored = new DOMParser().parseFromString(codeBlock(text.split("\n"), fence, (source: string) => splitHighlightedLines(highlight(source))), "text/html").body.firstElementChild;
  const result = colored?.querySelector("code");
  if (result) code.innerHTML = result.innerHTML;
}

function queue(block: HTMLElement) {
  if (highlighter) return colorize(block, highlighter);
  pending.add(block);
  load ||= import("./vendor/highlight.js").then((module) => {
    highlighter = module.default;
    for (const waiting of pending) if (waiting.isConnected) colorize(waiting, module.default);
    pending.clear();
  }, () => pending.clear());
}

if (typeof document !== "undefined") {
  const scan = (root: Element) => {
    if (root instanceof HTMLElement && root.matches(".markdown-code")) queue(root);
    for (const block of root.querySelectorAll<HTMLElement>(".markdown-code")) queue(block);
  };
  new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) if (node instanceof Element) scan(node);
  }).observe(document.documentElement, { childList: true, subtree: true });
  scan(document.documentElement);
}
