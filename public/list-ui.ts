import type { Person } from "../people.ts";
import { glyph } from "./icons.js";
import { escapeHtml } from "./markdown.ts";
import { ago } from "./dates.ts";
import { githubAppSlug, normalName } from "./labels.ts";

// Names here are the viewer's own (skills in config/viewer.json pick one by `icon`); glyphs come from icons.js.
const ICONS: Record<string, string> = {
  doc: "file-text",
  calendar: "calendar",
  search: "search",
  vscode: "code",
  terminal: "terminal",
  folder: "folder",
  copy: "copy",
  check: "check",
  download: "download",
  expand: "maximize",
  shrink: "minimize",
  external: "external-link",
  session: "sparkles",
  tokens: "chart-column",
  shakedown: "zap",
  "adversarial-pr-review": "crosshair",
  discuss: "messages-square",
  "ruthless-simplify": "scissors",
  refresh: "refresh-cw",
  trash: "trash-2",
  comment: "message-square",
  link: "link",
  conflict: "triangle-alert",
  review: "eye",
  pass: "check",
  approved: "circle-check",
  fail: "x",
  pending: "clock",
  settings: "settings",
  local: "folder-git-2",
  merge: "git-merge",
  unknown: "circle-help",
  progress: "circle-dot-dashed",
  todo: "circle",
  draft: "pen-line",
  preview: "globe",
  diff: "file-diff",
  play: "play",
  stop: "square",
  person: "user",
  branch: "git-branch",
  minimize: "minimize",
  keyboard: "keyboard",
  more: "ellipsis",
  plus: "plus",
};
export const icon = (name: string) => glyph(ICONS[name] || ICONS.unknown, "code-icon");
export const iconButton = (name: string, tip: string, attrs: string) => `<button type="button" class="code-icon-button" data-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}" ${attrs}>${icon(name)}</button>`;

export const when = (time: number | string) => `<time datetime="${new Date(time).toISOString()}" data-tip="${escapeHtml(new Date(time).toLocaleString())}">${ago(time)}</time>`;

// The overlay's left column opens with one label/value grid: facts first, then a row per set of actions.
export const sideFacts = (rows: [string, string | number | false | null | undefined][]) => `<dl class="code-side-facts">${rows.filter(([, value]) => value).map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join("")}</dl>`;
export const sideStatus = (kind: string, glyph: string, text: string, tip = "") => `<span class="code-side-status code-side-${kind}"${tip ? ` data-tip="${escapeHtml(tip)}"` : ""}>${icon(glyph)}${text}</span>`;
export const sideHead = (title: string, meta: string | number = "", tools = "") => `<header class="code-side-head"><h4>${title}${meta ? ` <span>${meta}</span>` : ""}</h4>${tools}</header>`;

// Keep branch marks and avatar initials on a stable hue for each name.
export function nameHue(name: string) {
  let hash = 2166136261;
  for (const char of name) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return Math.round(((hash >>> 0) * 137.508) % 360);
}

// One mark per person everywhere: the GitHub avatar over initials on a hue of the name, so a missing image still reads.
const initialsOf = (name: string) => name.replace(/^app\//, "").split(/[\s._-]+/).filter(Boolean).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "?";
// One picture per person everywhere: /api/people joins GitHub logins, emails and names across GitHub, Jira, Linear
// and Slack (people.ts), so a Jira assignee and a PR author who are the same person get the same avatar.
let people = new Map<string, Person>();
const knownApps = new Set<string>();
const failedAvatars = new Set<string>();
export const setPeople = (list: Person[] = []) => { people = new Map(list.flatMap((person) => person.keys.map((key) => [key, person] as const))); };
const personFor = (login: string, name?: string, email?: string) => (login && people.get(`l:${login.replace(/^app\//, "").toLowerCase()}`)) || (email && people.get(`e:${email.toLowerCase()}`)) || (name ? people.get(`n:${normalName(name)}`) : undefined);
export function handleAvatarError(event: Event) {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.matches(".code-avatar > img")) return;
  const src = img.getAttribute("src");
  if (src) failedAvatars.add(src);
  img.remove();
}

export const avatar = (login: string, name = login, email = "") => {
  const person = personFor(login, name, email);
  const app = githubAppSlug(login) || githubAppSlug(person?.login || "");
  if (app) knownApps.add(app);
  const bot = app || knownApps.has(login.toLowerCase()) || knownApps.has(person?.login.toLowerCase() || "");
  const src = bot ? "" : person?.avatar || (login ? `https://github.com/${encodeURIComponent(login)}.png?size=40` : "");
  const label = person?.name || name || "?";
  return `<span class="code-avatar" style="--hue:${nameHue(label)}" aria-hidden="true">${escapeHtml(initialsOf(label))}${src && !failedAvatars.has(src) ? `<img src="${escapeHtml(src)}" alt="" loading="lazy">` : ""}</span>`;
};

// A real name reads better than a handle: the person's name when it has a space, else their longest known full name.
export const displayName = (login: string, me?: string) => {
  if (login === me) return "you";
  const person = personFor(login);
  const full = (person?.keys || []).filter((key) => key.startsWith("n:") && key.includes(" ") && !key.includes("@")).map((key) => key.slice(2)).sort((a, b) => b.length - a.length)[0];
  return person?.name?.includes(" ") ? person.name : full ? full.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase()) : person?.name || login.replace(/^app\//, "");
};
