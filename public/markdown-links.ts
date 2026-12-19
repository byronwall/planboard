function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function codexThread(url: URL) {
  return url.hostname === "threads" && /^\/[a-z0-9-]+\/?$/i.test(url.pathname)
    && url.pathname.replaceAll("/", "") !== "new" && !url.search && !url.hash;
}

function claudeSession(url: URL) {
  if (url.hash) return false;
  // CLI sessions use a query parameter. Desktop sessions use a path.
  if (url.hostname === "resume") return !url.pathname.replace("/", "") && /^\?session=[a-f0-9-]{36}$/i.test(url.search);
  return !url.search && /^(?:claude\.ai\/epitaxy|session)\/local_[a-z0-9-]+\/?$/i.test(`${url.hostname}${url.pathname}`);
}

function chatProvider(url: URL): "Codex" | "Claude Code" | "ChatGPT" | null {
  if (url.protocol === "codex:" && codexThread(url)) return "Codex";
  if (url.protocol === "claude:" && claudeSession(url)) return "Claude Code";
  if (url.protocol === "https:" && ["chatgpt.com", "chat.openai.com"].includes(url.hostname)
      && /^\/(?:g\/[^/]+\/)?c\/[a-z0-9-]+\/?$/i.test(url.pathname)) return "ChatGPT";
  return null;
}

// Only existing conversations qualify; new-chat and shared-snapshot URLs do not.
export function chatLink(href: string) {
  try {
    const url = new URL(href);
    if (url.username || url.password || url.port) return null;
    const provider = chatProvider(url);
    if (provider) return { href: url.href, provider };
  } catch { /* Unavailable or malformed URLs are not conversation links. */ }
  return null;
}

// "codex:<thread id>" or "claude:<desktop or CLI id>" for a Codex or Claude chat link; null for anything else.
export function sessionKey(href: string | null | undefined) {
  const codex = /^codex:\/\/threads\/([a-f0-9-]{36})\/?$/i.exec(href || "");
  if (codex) return `codex:${codex[1]}`;
  const claude = /^claude:\/\/(?:claude\.ai\/epitaxy|session)\/(local_[a-f0-9-]{36})\/?$/i.exec(href || "") || /^claude:\/\/resume\?session=([a-f0-9-]{36})$/i.exec(href || "");
  return claude ? `claude:${claude[1]}` : null;
}

export function extractChatLinks(markdown = "") {
  const links = new Map<string, NonNullable<ReturnType<typeof chatLink>> & { label: string }>();
  // Examples and executable prompts must not create apparent chat associations.
  const prose = markdown.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*(?:\n|$)/gm, "").replace(/`[^`\n]*`/g, "");
  for (const match of prose.matchAll(/(?<!!)\[([^\]]+)\]\(([^\s)]+)\)/g)) {
    const link = chatLink(match[2]);
    if (link && !links.has(link.href)) links.set(link.href, { ...link, label: match[1] });
  }
  return [...links.values()];
}

const WORKSPACE = "https://plan-viewer.local";

function markdownUrl(value: string, currentPath: string) {
  if (!value) return null;
  try {
    const repositoryRelative = /^(daily|tasks|reference|config)\//.test(value) ? `/${value}` : value;
    return new URL(repositoryRelative, `${WORKSPACE}/${currentPath}`);
  } catch {
    return null;
  }
}

type Unavailable = { kind: "unavailable" };
type MarkdownLink = Unavailable | { kind: "document"; path: string; anchor: string } | { kind: "external" | "app"; href: string };

function webLink(url: URL): MarkdownLink {
  if (url.origin !== WORKSPACE) return { kind: "external", href: url.href };
  const path = safeDecode(url.pathname.slice(1));
  if (!/^(daily|reference)\/.+\.(md|txt)$/.test(path) && !/^tasks\/TASK-\d{4}\/.+\.(md|txt)$/.test(path)) return { kind: "unavailable" };
  return { kind: "document", path, anchor: safeDecode(url.hash.slice(1)) };
}

export function resolveMarkdownLink(href: string, currentPath: string): MarkdownLink {
  const value = href.trim();
  const url = markdownUrl(value, currentPath);
  if (!url) return { kind: "unavailable" };
  if (url.protocol === "http:" || url.protocol === "https:") return webLink(url);
  if (url.protocol === "mailto:") return { kind: "external", href: url.href };
  if ((url.protocol === "codex:" || url.protocol === "claude:") && chatLink(value)) return { kind: "app", href: url.href };
  return { kind: "unavailable" };
}

function localPath(value: string, currentPath: string) {
  const url = markdownUrl(value, currentPath);
  if (!url || url.origin !== WORKSPACE || url.search || url.hash) return "";
  return safeDecode(url.pathname.slice(1));
}

// Linear uploads need the API key, so the server downloads them once into the workspace's tmp/ and serves the copy.
const LINEAR_UPLOAD = /^https:\/\/uploads\.linear\.app\/[\w./-]+$/;

type MarkdownAsset = Unavailable | { kind: "remote"; href: string; diagram?: never; path?: never }
  | { kind: "asset"; path: string; diagram: true; href: string }
  | { kind: "asset"; path: string; diagram?: never; href?: never };

export function resolveMarkdownAsset(href: string, currentPath: string): MarkdownAsset {
  const value = href.trim();
  if (LINEAR_UPLOAD.test(value)) return { kind: "remote", href: `/api/linear-image?${new URLSearchParams({ url: value })}` };
  if (/^\/api\/github-image\?[\w=&%./-]+$/.test(value)) return { kind: "remote", href: value };
  const path = localPath(value, currentPath);
  if (/^(daily|tasks|reference)\/.+\.draft$/i.test(path)) return { kind: "asset", path, diagram: true, href: diagramHref(path) };
  if (!/^(daily|tasks|reference)\/.+\.(?:png|jpe?g|gif|webp|svg)$/i.test(path)) return { kind: "unavailable" };
  return { kind: "asset", path };
}

export function resolveMarkdownAttachment(href: string, currentPath: string): Unavailable | { kind: "asset"; path: string } {
  const path = localPath(href.trim(), currentPath);
  if (!/^(daily|tasks|reference)\/.+\.(?:png|jpe?g|gif|webp|svg|dot|draft)$/i.test(path)) return { kind: "unavailable" };
  return { kind: "asset", path };
}

export function documentHref(path: string, anchor?: string) {
  const query = new URLSearchParams({ path });
  return `?${query}${anchor ? `#${encodeURIComponent(anchor)}` : ""}`;
}

// Every asset and diagram URL carries a version: the file's modification time when a listing knows it, or the moment
// the live stream last said it changed. A browser keeps decoded images in memory by URL for the life of the page and
// reuses them on re-render without asking the server, so an unversioned URL showed the old picture until a reload.
const assetVersions = new Map<string, number>();
const versioned = (base: string, path: string, modified?: number) => {
  const version = Math.max(assetVersions.get(path) || 0, Number(modified) || 0);
  return `${base}?${new URLSearchParams(version ? { path, v: String(Math.round(version)) } : { path })}`;
};

export function assetHref(path: string, modified?: number) {
  return versioned("/api/asset", path, modified);
}

// A `.draft` diagram, drawn from its source by the server.
export function diagramHref(path: string, modified?: number) {
  return versioned("/api/diagram", path, modified);
}

// A file changed on disk: later URLs for it get a new version, and every picture of it already on the page (any view,
// overlay or thumbnail) reloads in place.
export function refreshAssetImages(path: string) {
  assetVersions.set(path, Date.now());
  for (const img of document.querySelectorAll<HTMLImageElement>('img[src*="/api/asset?"], img[src*="/api/diagram?"]')) {
    const url = new URL(img.src, location.href);
    if (url.searchParams.get("path") !== path) continue;
    url.searchParams.set("v", String(assetVersions.get(path)));
    img.src = `${url.pathname}?${url.searchParams}`;
  }
}
