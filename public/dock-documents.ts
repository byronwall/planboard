import type { DocumentSummary } from "../server.ts";
import { escapeHtml, SERVICE_ICONS } from "./markdown.ts";
import { docItem, documentIcon, linkList, linkRow } from "./dock-links.ts";
import { glyph } from "./icons.js";
import { isTaskAsset, taskDir, taskFile, taskOfPath, taskRelative } from "./layout.ts";
import { formatDateTime } from "./dates.ts";

// A task's supporting documents. A task folder can hold hundreds of small files in subfolders (an agent's break-it runs,
// say), so the panel browses one folder at a time: a breadcrumb back up, the folder's subfolders as rows with their file
// count and newest edit, then its own files newest first under day headings, each row with its `##` sections and size.
// "Subfolders" lists every file below the folder instead, each with its folder path, and the filter searches the names
// and paths of everything below the folder. The sort and the Subfolders switch are remembered for every task; the
// folder and filter for the task until another of its documents opens.
type Sort = "edited" | "created" | "name";
type FileInfo = Pick<DocumentSummary, "path" | "modified" | "created"> & { title?: string };
type Folder = { name: string; path: string; count: number; latest: number };
type BrowserState = {
  taskId: string; currentPath: string; subDocuments: DocumentSummary[]; hasFolders: boolean;
  folder: string; filter: string;
};
type BrowseOptions = { folder?: string; nested?: boolean; filter?: string; sort?: Sort };
const DOC_SORTS: [Sort, string][] = [["edited", "Edited"], ["created", "Created"], ["name", "Name"]];
const SORT_KEY = "plan-viewer:document-sort";
const NESTED_KEY = "plan-viewer:document-nested";
const sortKey = (value: string | null | undefined) => DOC_SORTS.find(([key]) => key === value)?.[0];
export function documentSort(): Sort {
  try { return sortKey(localStorage.getItem(SORT_KEY)) ?? "edited"; } catch { return "edited"; }
}
export const saveDocumentSort = (key: Sort) => { try { localStorage.setItem(SORT_KEY, key); } catch {} };
const documentNested = () => { try { return localStorage.getItem(NESTED_KEY) === "1"; } catch { return false; } };
const saveDocumentNested = (on: boolean) => { try { localStorage.setItem(NESTED_KEY, on ? "1" : "0"); } catch {} };

const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);
function dayLabel(time: number, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(time)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const date = new Date(time);
  if (days > 1 && days < 7) return formatDateTime(date, undefined, { weekday: "long", month: "short", day: "numeric" });
  return formatDateTime(date, undefined, { month: "short", day: "numeric", year: date.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}
// Today's rows say how long ago; older rows sit under their day's heading, so they give the time of day.
function timeLabel(time: number, now = Date.now()) {
  if (startOfDay(time) !== startOfDay(now)) return formatDateTime(time, undefined, { hour: "numeric", minute: "2-digit" });
  const minutes = Math.round((now - time) / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`;
}
// Folder rows have no day heading over them, so an older one names its day.
const whenLabel = (time: number) => startOfDay(time) === startOfDay(Date.now()) ? timeLabel(time) : dayLabel(time);
const stamp = (time: number) => formatDateTime(time, undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const words = (count: number) => count < 1000 ? `${count} words` : `${(count / 1000).toFixed(count < 10_000 ? 1 : 0).replace(/\.0$/, "")}k words`;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

// A document's folder inside its task folder: "" for one beside TASK-NNNN.md, "break-it/2358" for one below.
export const documentFolder = (path: string) => taskRelative(path).split("/").slice(0, -1).join("/");

// Escaped text with each filter term wrapped in <mark>.
function marked(text: string, terms: string[]) {
  if (!terms.length) return escapeHtml(text);
  const pattern = new RegExp(terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
  let html = "", at = 0;
  for (const match of text.matchAll(pattern)) {
    html += `${escapeHtml(text.slice(at, match.index))}<mark>${escapeHtml(match[0])}</mark>`;
    at = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(at));
}

function documentFacts(sub: DocumentSummary, sort: Sort) {
  const { words: count = 0, images = 0, headings = [] } = sub.outline || {};
  const time = sort === "created" ? sub.created : sub.modified;
  const sections = headings.length > 4 ? [...headings.slice(0, 4), `+${headings.length - 4} more`] : headings;
  const created = sub.created || sub.modified;
  const when = sub.created && sub.modified && Math.abs(sub.modified - sub.created) > 60_000
    ? `Edited ${stamp(sub.modified)} · created ${stamp(sub.created)}` : created ? `Created ${stamp(created)}` : "";
  // Name has no day headings, so an older row names its day; a row with no sections keeps its facts on one line.
  const label = time && (sort === "name" ? whenLabel(time) : timeLabel(time));
  const size = images ? `${words(count)} · ${plural(images, "image")}` : words(count);
  return { when, sections, size, time, label };
}

function documentRow(sub: DocumentSummary, currentPath: string, sort: Sort, { folder, showPath, terms }: { folder: string; showPath: boolean; terms: string[] }) {
  const { when, sections, size, time, label } = documentFacts(sub, sort);
  // Below the folder being browsed, the row leads with where it sits, so two summary.txt files read apart.
  const where = showPath ? documentFolder(sub.path).slice(folder ? folder.length + 1 : 0) : "";
  return `<a class="markdown-document-link dock-link dock-doc"${sub.path === currentPath ? ' aria-current="page"' : ""} href="?${new URLSearchParams({ path: sub.path })}" data-document-path="${escapeHtml(sub.path)}" data-document-anchor="" title="${escapeHtml(`${taskRelative(sub.path)}\n${when}`)}">`
    + `<span class="dock-link-icon">${documentIcon}</span>`
    + `<span class="dock-link-detail">${where ? `<span class="dock-doc-path">${marked(`${where}/`, terms)}</span>` : ""}${marked(sub.title, terms).replace(/`([^`]+)`/g, "<code>$1</code>")}${sections.length ? `<span class="dock-doc-sections">${sections.map(escapeHtml).join('<span aria-hidden="true"> · </span>')}</span>` : ""}</span>`
    + `<span class="dock-doc-facts${sections.length ? "" : " is-inline"}"><span>${size}</span>${time ? `<time datetime="${new Date(time).toISOString()}">${label}</time>` : ""}</span>`
    + `${glyph("arrow-right", "dock-link-out")}</a>`;
}

function folderRow(entry: Folder & { folders: number }) {
  return `<button type="button" class="dock-link dock-doc dock-folder" data-doc-folder="${escapeHtml(entry.path)}">`
    + `<span class="dock-link-icon">${glyph("folder", "dock-glyph")}</span>`
    + `<span class="dock-link-detail"><span class="dock-folder-name">${escapeHtml(entry.name)}/</span><span class="dock-folder-count">${plural(entry.count, "file")}${entry.folders ? ` · ${plural(entry.folders, "folder")}` : ""}</span></span>`
    + `<span class="dock-doc-facts">${entry.latest ? `<time datetime="${new Date(entry.latest).toISOString()}">${whenLabel(entry.latest)}</time>` : ""}</span>`
    + `${glyph("chevron-right", "dock-link-out")}</button>`;
}

const ORDER: Record<Sort, (a: FileInfo, b: FileInfo) => number> = {
  edited: (a, b) => (b.modified || 0) - (a.modified || 0),
  created: (a, b) => (b.created || b.modified || 0) - (a.created || a.modified || 0),
  name: (a, b) => (a.title ?? a.path).localeCompare(b.title ?? b.path, undefined, { numeric: true }),
};
const sortDocuments = <T extends FileInfo>(subDocuments: T[], sort: Sort) => [...subDocuments].sort((a, b) => ORDER[sort](a, b) || a.path.localeCompare(b.path));

const documentTime = (sub: FileInfo, sort: Sort) => (sort === "created" ? sub.created : 0) || sub.modified || 0;

function childFolders(below: FileInfo[], folder: string, prefix: string, sort: Sort) {
  const folders = new Map<string, Folder & { inner: Set<string> }>();
  for (const sub of below) {
    const [name, inner] = documentFolder(sub.path).slice(prefix.length).split("/");
    if (!name || documentFolder(sub.path) === folder) continue;
    const entry = folders.get(name) || { name, path: prefix + name, count: 0, inner: new Set<string>(), latest: 0 };
    entry.count += 1;
    if (inner) entry.inner.add(inner);
    entry.latest = Math.max(entry.latest, documentTime(sub, sort));
    folders.set(name, entry);
  }
  const byName = (a: Folder, b: Folder) => a.name.localeCompare(b.name, undefined, { numeric: true });
  return [...folders.values()].map(({ inner, ...entry }) => ({ ...entry, folders: inner.size })).sort(sort === "name" ? byName : (a, b) => b.latest - a.latest || byName(a, b));
}

// What the panel shows for one folder of a task: the subfolders directly in it, each counting every file below it, and
// the files to list, which are the folder's own, or everything below it when `nested` or a filter is on. A filter keeps
// the files whose path inside the task or title holds every word.
export function browseDocuments<T extends FileInfo>(subDocuments: T[], { folder = "", nested = false, filter = "", sort = "edited" }: BrowseOptions = {}) {
  const prefix = folder ? `${folder}/` : "";
  const below = subDocuments.filter((sub) => `${documentFolder(sub.path)}/`.startsWith(prefix) || documentFolder(sub.path) === folder);
  const terms = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (sub: FileInfo) => terms.every((term) => `${taskRelative(sub.path)} ${sub.title ?? ""}`.toLowerCase().includes(term));
  const listed = terms.length ? below.filter(matches) : nested ? below : below.filter((sub) => documentFolder(sub.path) === folder);
  return {
    folders: nested || terms.length ? [] : childFolders(below, folder, prefix, sort),
    files: sortDocuments(listed, sort),
    total: below.length,
    terms,
  };
}

const taskAssets = (documents: DocumentSummary[], taskId: string) => documents.filter((candidate) => taskOfPath(candidate.path) === taskId && isTaskAsset(candidate.path));

// The task, then its documents in the Documents panel's order: what N and P step through from the task or any of them.
export function taskDocumentSequence(path: string, documents: DocumentSummary[]) {
  const taskId = taskOfPath(path);
  if (!taskId) return [];
  const task = documents.find((candidate) => candidate.path === taskFile(taskId));
  const subs = sortDocuments(taskAssets(documents, taskId), documentSort());
  return subs.length ? [...(task ? [task] : []), ...subs] : [];
}

// Each task's documents and where its panel is browsing, so a sort, folder or filter change redraws the list in place and
// a live refresh of the same document keeps the folder and filter.
const browsers = new Map<string, BrowserState>();

const section = (label: string, count: number, rows: string) => `<section class="dock-channel"><h4 class="dock-channel-heading"><span class="dock-channel-name">${escapeHtml(label)}</span><small>${count}</small></h4>${rows}</section>`;

function fileRows(files: DocumentSummary[], sort: Sort, row: (file: DocumentSummary) => string, hasFolders: boolean) {
  if (sort === "name") {
    const body = files.map(row).join("");
    return files.length && hasFolders ? section("Files", files.length, body) : body;
  }
  const days = Map.groupBy(files, (sub) => dayLabel(documentTime(sub, sort)));
  return [...days].map(([label, subs]) => section(label, subs.length, subs.map(row).join(""))).join("");
}

function documentListHtml(state: BrowserState) {
  const sort = documentSort();
  const nested = documentNested();
  const { folders, files, terms } = browseDocuments(state.subDocuments, { folder: state.folder, nested, filter: state.filter, sort });
  const options = { folder: state.folder, showPath: nested || terms.length > 0, terms };
  const row = (sub: DocumentSummary) => documentRow(sub, state.currentPath, sort, options);
  if (folders.length || files.length) {
    const directory = folders.length ? section("Folders", folders.length, folders.map(folderRow).join("")) : "";
    return directory + fileRows(files, sort, row, folders.length > 0);
  }
  const where = state.folder ? `${state.folder}/` : "this task";
  return `<p class="dock-empty">${terms.length ? `Nothing in ${escapeHtml(where)} matches “${escapeHtml(state.filter.trim())}”.` : `No files in ${escapeHtml(where)}.`}</p>`;
}

function crumbsHtml(state: BrowserState) {
  const parts = state.folder ? state.folder.split("/") : [];
  const crumb = (label: string, path: string, current: boolean) => current
    ? `<span class="dock-doc-crumb" aria-current="location">${escapeHtml(label)}</span>`
    : `<button type="button" class="dock-doc-crumb" data-doc-folder="${escapeHtml(path)}">${escapeHtml(label)}</button>`;
  return [crumb(state.taskId, "", !parts.length), ...parts.map((part, index) => crumb(part, parts.slice(0, index + 1).join("/"), index === parts.length - 1))].join('<span class="dock-doc-slash" aria-hidden="true">/</span>');
}

const filterPlaceholder = (state: BrowserState) => {
  const { total } = browseDocuments(state.subDocuments, { folder: state.folder });
  return `Filter ${plural(total, "file")}`;
};

function documentLists(subDocuments: DocumentSummary[], currentPath: string, parentTask: DocumentSummary | undefined, taskId: string) {
  const previous = browsers.get(taskId);
  const hasFolders = subDocuments.some((sub) => documentFolder(sub.path));
  // A document in a subfolder opens the panel on its own folder, so its siblings are the list.
  const own = taskOfPath(currentPath) === taskId && isTaskAsset(currentPath) ? documentFolder(currentPath) : "";
  const keep = previous?.currentPath === currentPath;
  const state = { taskId, subDocuments, currentPath, hasFolders, folder: keep ? previous.folder : own, filter: keep ? previous.filter : "" };
  if (state.folder && !subDocuments.some((sub) => `${documentFolder(sub.path)}/`.startsWith(`${state.folder}/`))) state.folder = "";
  browsers.set(taskId, state);
  // An asset page leads with its task, so the way back is the first row whatever the sort.
  const content = `${parentTask ? linkList(linkRow(docItem(parentTask, parentTask.path), SERVICE_ICONS.task), true, 'data-doc-parent=""') : ""}<div class="dock-source-list dock-doc-list" data-doc-list="${escapeHtml(taskId)}">${documentListHtml(state)}</div>`;
  return { content, tools: documentTools(state) };
}

// The header's controls: the sort switch, and for a task with subfolders or many files, the folder breadcrumb, a filter
// and the Subfolders switch on a second row.
function documentTools(state: BrowserState) {
  const { taskId } = state;
  const sort = `<div class="dock-sort" role="group" aria-label="Sort documents">${DOC_SORTS.map(([key, label]) => `<button type="button" data-doc-sort="${key}" aria-pressed="${key === documentSort()}">${label}</button>`).join("")}</div>`;
  if (!state.hasFolders && state.subDocuments.length <= 12) return sort;
  return `${sort}<div class="dock-doc-bar" data-doc-browser="${escapeHtml(taskId)}">`
    + (state.hasFolders ? `<nav class="dock-doc-crumbs" aria-label="Folder" data-doc-crumbs>${crumbsHtml(state)}</nav>` : '<span class="dock-doc-crumbs"></span>')
    + `<label class="dock-doc-filter">${glyph("search", "dock-glyph")}<input type="search" data-doc-filter placeholder="${escapeHtml(filterPlaceholder(state))}" value="${escapeHtml(state.filter)}" aria-label="Filter documents" autocomplete="off" spellcheck="false"></label>`
    + (state.hasFolders ? `<button type="button" class="dock-doc-nested" data-doc-nested aria-pressed="${documentNested()}" title="List the files in every folder below this one, each with its folder path">Subfolders</button>` : "")
    + `</div>`;
}

// Redraw a Documents panel's list after its sort, folder, filter or Subfolders switch changes, holding the panel's
// height so a shorter list doesn't pull it up under the pointer.
export function updateDocumentBrowser(panel: HTMLElement, change: { folder?: string; filter?: string } = {}) {
  const list = panel.querySelector<HTMLElement>("[data-doc-list]");
  if (!list?.dataset.docList) return;
  const state = browsers.get(list.dataset.docList);
  if (!state) return;
  const moved = "folder" in change && change.folder !== state.folder;
  Object.assign(state, change);
  panel.style.minHeight = `${panel.offsetHeight}px`;
  list.innerHTML = documentListHtml(state);
  const crumbs = panel.querySelector("[data-doc-crumbs]");
  if (crumbs) crumbs.innerHTML = crumbsHtml(state);
  const filter = panel.querySelector<HTMLInputElement>("[data-doc-filter]");
  if (filter) filter.placeholder = filterPlaceholder(state);
  panel.querySelector("[data-doc-nested]")?.setAttribute("aria-pressed", String(documentNested()));
  if (moved || "filter" in change) panel.scrollTop = 0;
}

// A folder crumb above the title: open the Documents panel browsing that folder, with the filter cleared.
export function openDocumentFolder(root: ParentNode, folder: string) {
  const panel = root.querySelector<HTMLElement>("#dock-documents");
  if (!panel) return;
  updateDocumentBrowser(panel, { folder, filter: "" });
  const filter = panel.querySelector<HTMLInputElement>("[data-doc-filter]");
  if (filter) filter.value = "";
  if (!panel.matches(":popover-open")) panel.showPopover();
}

// A sort switch click: redraw the list in that order and remember it for every task.
export function selectDocumentSort(button: HTMLElement) {
  const panel = button.closest<HTMLElement>(".doc-dock-panel");
  const key = sortKey(button.dataset.docSort);
  if (!panel || !key) return;
  for (const other of panel.querySelectorAll("[data-doc-sort]")) other.setAttribute("aria-pressed", String(other === button));
  saveDocumentSort(key);
  updateDocumentBrowser(panel);
}

// The Subfolders switch: list everything below the folder, or only its own files and its folders.
export function toggleDocumentNested(button: HTMLElement) {
  const panel = button.closest<HTMLElement>(".doc-dock-panel");
  if (!panel) return;
  saveDocumentNested(button.getAttribute("aria-pressed") !== "true");
  updateDocumentBrowser(panel);
}

export function documentsPanel(doc: DocumentSummary, documents: DocumentSummary[], taskId: string) {
  // Supporting documents an agent filed in the task's folder beside `TASK-NNNN.md`. An asset page lists its siblings
  // the same way, with the parent task first, so the task's other files are one click away.
  if (!taskId) return null;
  const subDocuments = taskAssets(documents, taskId);
  if (!subDocuments.length) return null;
  const parentTask = doc.task ? undefined : documents.find((candidate) => candidate.path === taskFile(taskId));
  const latest = Math.max(...subDocuments.map((sub) => sub.modified || 0));
  const edited = latest ? ` · last edited ${dayLabel(latest).toLowerCase()}` : "";
  const { content, tools } = documentLists(subDocuments, doc.path, parentTask, taskId);
  return {
    key: "documents", label: "Documents", icon: documentIcon, badge: String(subDocuments.length),
    title: "Task documents", meta: `${subDocuments.length} in ${taskDir(taskId)}/${edited}`,
    content, tools,
  };
}
