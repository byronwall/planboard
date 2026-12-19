import type { Thread } from "../chat-threads.ts";
import { escapeHtml } from "./markdown.ts";

// Model IDs as people say them, with a hue per family so Opus, Fable, Sol and Luna read apart at a glance.
const FAMILY_HUES: Partial<Record<string, number>> = { opus: 280, sonnet: 212, haiku: 150, fable: 18, sol: 38, luna: 238, terra: 128, astra: 186, codex: 200, mini: 330 };
const title = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
export function modelInfo(id?: string) {
  if (!id) return null;
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:\b|-)/i.exec(id);
  if (claude) return { name: `${title(claude[1])} ${claude[2]}${claude[3] ? "." + claude[3] : ""}`, family: claude[1].toLowerCase() };
  const gpt = /^gpt-([\d.]+)(?:-(.+))?$/i.exec(id);
  if (gpt) {
    const words = (gpt[2] || "").split("-").filter(Boolean);
    return { name: [`GPT-${gpt[1]}`, ...words.map(title)].join(" "), family: (words[0] || "gpt").toLowerCase() };
  }
  if (id === "codex-auto-review") return { name: "Auto review", family: "codex" };
  return { name: id, family: id.toLowerCase() };
}
export const hueOf = (text: string) => [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 360, 7);
const EFFORT: Partial<Record<string, number>> = { minimal: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5, ultra: 5 };

// Shared with Needs you, so a session shows its model and effort the same way in both places.
export function modelCell(thread: Pick<Thread, "model" | "effort">) {
  const model = modelInfo(thread.model);
  if (!model) return '<span class="chat-none">—</span>';
  const hue = FAMILY_HUES[model.family] ?? hueOf(model.family);
  const level = thread.effort ? EFFORT[thread.effort] : undefined;
  const effort = thread.effort
    ? `<span class="chat-effort" data-level="${level ?? 0}" data-tip="Reasoning effort: ${escapeHtml(thread.effort)}${level === undefined ? "" : ` (${level} of 5)`}" aria-label="Reasoning effort: ${escapeHtml(thread.effort)}">${"<i></i>".repeat(5)}</span>`
    : "";
  return `<div class="chat-model-line"><span class="chat-model" style="--hue:${hue}" data-tip="${escapeHtml(thread.model)}"><i aria-hidden="true"></i>${escapeHtml(model.name)}</span>${effort}</div>`;
}
