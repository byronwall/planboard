import { assetHref, diagramHref, escapeHtml as esc, renderMarkdown } from "./markdown.ts";
import { sectionDecision } from "./routines.ts";
import { taskFile } from "./layout.ts";
import { icon } from "./list-ui.ts";

function documentPath(d: DOMStringMap) {
  return d.documentPath || d.imageLink || d.diagramLink || d.imagePath || d.diagram || d.unavailablePath;
}

function checkDocuments(fragment: DocumentFragment, s, files, target) {
  for (const link of fragment.querySelectorAll<HTMLElement>(".markdown-document-link, .markdown-asset-link, .markdown-image-trigger, [data-unavailable-path]")) {
    const d = link.dataset;
    const raw = documentPath(d);
    if (d.documentAnchor?.startsWith("recommendation-") && sectionDecision(raw, d.documentAnchor)) {
      link.classList.add("rt-link");
      continue;
    }
    if (!raw || files.has(raw) && !d.unavailablePath || s.keys.some(k => k.kind === "task" && k.label && taskFile(k.id) === raw)) continue;
    link.replaceWith(target(raw, link.textContent || link.querySelector("img")?.alt || raw));
  }
}

function checkPulls(fragment: DocumentFragment, keys) {
  for (const link of fragment.querySelectorAll<HTMLAnchorElement>("a.markdown-external-link")) {
    const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i.exec(link.href);
    if (!match || link.closest(".outbound-panel")) continue;
    const pulls = keys.filter(k => k.kind === "pr" && k.number === Number(match[2]));
    const known = pulls.find(k => k.slug === match[1].toLowerCase());
    if (known) continue;
    const label = link.textContent.replace(/[\u2060\s]*\(opens in a new tab\)$/, "").trim();
    if (label === "#" + match[2] && pulls.length === 1) link.href = `https://github.com/${pulls[0].slug}/pull/${match[2]}`;
    else link.replaceWith(document.createTextNode(label));
  }
}

function linkPlainPaths(fragment: DocumentFragment, paths, target) {
  const names = Object.keys(paths).sort((a, b) => b.length - a.length);
  if (!names.length) return;
  const regex = new RegExp("(?<![\\w./~-])(" + names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")(?![\\w/-])", "g");
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.parentElement?.closest("a, button, .nv-missing, pre, textarea")) continue;
    const text = node.data;
    let start = 0;
    for (const match of text.matchAll(regex)) {
      node.before(text.slice(start, match.index), target(match[0], match[0]));
      start = match.index + match[0].length;
    }
    if (start) node.data = text.slice(start);
  }
}

// Check the rendered links before attaching images or exposing click targets.
// Reports can mix Markdown destinations, code spans and plain paths on one line.
export function checkedMarkup(host, html, s) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = template.content;
  if (!s?.paths) return host.replaceChildren(fragment);
  const paths = s.paths;
  const files = new Map([...(s.links || []), ...s.artifacts].filter(a => a.path).map(a => [a.path, a]));
  const target = (raw, label) => {
    const file = files.get(paths[raw] || raw);
    const node = document.createElement(file ? "button" : "span");
    node.textContent = label;
    node.className = file ? "nv-more nv-path" : "nv-missing";
    if (file && node instanceof HTMLButtonElement) {
      node.type = "button";
      node.dataset.tip = file.path;
      if (file.kind === "path") node.dataset.nvFile = file.path;
      else if (file.kind === "image" || file.kind === "diagram") node.dataset.nvAsset = file.path;
      else node.dataset.taskPeek = file.path;
    }
    return node;
  };
  checkDocuments(fragment, s, files, target);
  checkPulls(fragment, s.keys);
  linkPlainPaths(fragment, paths, target);
  host.replaceChildren(fragment);
}

export function modified(event: MouseEvent) {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

function assetPath(d: DOMStringMap) {
  return d.nvAsset || d.taskPeek || d.documentPath || d.imagePath || d.imageLink || d.diagram || d.diagramLink || d.codeReview;
}

function readerImage(path: string) {
  const diagram = /\.draft$/i.test(path);
  const src = (diagram ? diagramHref : assetHref)(path);
  return `<button class="markdown-image-trigger" ${diagram ? "data-diagram" : "data-image-path"}="${esc(path)}"><img class="markdown-image" alt="${esc(path)}" src="${esc(src)}"></button>`;
}

// The side reader follows the current selection. Narrow panes can show only an inline report.
export function createReader(root, pane, currentItem, initial: string, { documentArticle, peek, openDiagram }) {
  const reader = root.querySelector(".nv-reader");
  let reading = initial, rendered = "";
  const wide = () => root.getBoundingClientRect().width >= 2020;
  function read(target: string) {
    reading = target;
    const url = new URL(location.href);
    if (reading) url.searchParams.set("read", reading);
    else url.searchParams.delete("read");
    history.replaceState(history.state, "", url);
    showReader();
  }

  async function loadDocument(path: string, host, content, key: string) {
    try {
      const response = await fetch("/api/document?" + new URLSearchParams({ path }));
      const doc = await response.json();
      if (!response.ok) throw new Error(doc.error || "Could not read the document.");
      if (key !== rendered || !content.isConnected) return;
      host.querySelector("strong").textContent = doc.title || path;
      content.innerHTML = documentArticle(doc, path, "nv");
      const anchor = reading.split("#")[1];
      const heading = anchor && content.querySelector("#nv-" + CSS.escape(anchor));
      if (heading) host.scrollTop = heading.offsetTop - host.firstElementChild.offsetHeight;
    } catch (error) { content.textContent = error.message; }
  }

  function canOpen(item, side: boolean, report: boolean) {
    if (!reading || !item) return false;
    return report ? Boolean(item.closing) : side;
  }

  function readerHost(side: boolean, report: boolean, open: boolean) {
    const inline = pane.querySelector(".nv-inline");
    const host = side ? reader : inline;
    reader.hidden = !(side && open);
    if (inline) inline.hidden = side || !open;
    pane.querySelector("[data-report]")?.setAttribute("aria-expanded", open && report);
    if (!open || !host) {
      rendered = "";
      reader.replaceChildren();
      inline?.replaceChildren();
      return;
    }
    return host;
  }

  async function showReader() {
    const selected = currentItem();
    const item = selected?.review || selected;
    const report = reading === "report";
    const path = reading.split("#")[0];
    const side = wide();
    const host = readerHost(side, report, canOpen(item, side, report));
    if (!host) return;
    const key = JSON.stringify([side, item.id, reading, report && item.closing, item.paths, item.recommendation]);
    if (rendered === key && host.childElementCount) return;
    rendered = key;
    host.innerHTML = `<header><strong>${report ? "Full report" : esc(path.split("/").pop())}</strong>
      <button class="code-icon-button" data-nv-close aria-label="Close reader (Esc)">${icon("fail")}</button></header><div class="nv-content">Loading…</div>`;
    host.scrollTop = 0;
    const content = host.lastElementChild;
    if (report) return checkedMarkup(content, `<div class="markdown nv-report">${renderMarkdown(item.closing, "")}</div>`, item);
    if (/\.(?:draft|svg|png|webp|gif|jpe?g)$/i.test(path)) {
      content.innerHTML = readerImage(path);
      return;
    }
    return loadDocument(path, host, content, key);
  }

  function openAsset(path: string) {
    const trigger = [...pane.querySelectorAll(".nv-thumb")].find(el => (el.dataset.imagePath || el.dataset.diagram) === path);
    if (trigger) return trigger.click();
    if (/\.draft$/i.test(path)) return openDiagram(path);
    window.open(assetHref(path), "_blank", "noreferrer");
  }

  // A diagram always opens in the image viewer. Clicking an image in the reader opens it there too.
  function canRead(event: MouseEvent, el: HTMLElement, path: string) {
    if (!wide() || /\.draft$/i.test(path) || modified(event)) return false;
    return !(reader.contains(el) && el.matches(".markdown-image-trigger") && reading === path);
  }

  function follow(event: MouseEvent, el: HTMLElement) {
    const attrs = el.dataset;
    const path = assetPath(attrs);
    if (!path) return false;
    if (canRead(event, el, path)) {
      event.preventDefault();
      event.stopPropagation();
      read(path + (attrs.documentAnchor ? "#" + attrs.documentAnchor : ""));
      return true;
    }
    if (attrs.documentPath && el.matches(".rt-link") && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      peek(path, attrs.documentAnchor);
      return true;
    }
    if (!attrs.nvAsset) return false;
    openAsset(path);
    return true;
  }

  let wideBefore = wide();
  const resize = new ResizeObserver(() => {
    if (!root.isConnected) return resize.disconnect();
    if (wideBefore === wide()) return;
    wideBefore = wide();
    requestAnimationFrame(showReader);
  });
  resize.observe(root);
  return {
    get target() { return reading; },
    clear() { reading = ""; },
    disconnect() { resize.disconnect(); },
    read, showReader, follow,
  };
}
