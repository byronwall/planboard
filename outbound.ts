// Outbound drafts: task assets whose front matter says what to send, where, and whether the user approved it.
// The viewer reads them, records the user's Approve / Send back / Drop on the exact text shown, and runs the
// workspace's configured send command. It never sends anything itself; `outbound.approve` or `outbound.send` in
// config/viewer.json does.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { config, revises } from "./public/config.ts";
import { taskFolderFiles } from "./task-files.ts";
import { fileCache } from "./file-cache.ts";
import { withFile } from "./file-queue.ts";
import { spawnDetached } from "./spawn-detached.ts";

export type OutboundFields = Record<string, string>;
export interface OutboundDraft {
  path: string;
  fields: OutboundFields;
  sha: string;
  body: string;
  title: string;
  modified: number;
}

const FRONT = /^---\n([\s\S]*?)\n---\n/;
const BODY = /^<!-- (jira|send):start -->[ \t]*\n([\s\S]*?)\n?^<!-- \1:end -->[ \t]*$/m; // markers on their own lines only, so one quoted in the notes is not the body; mirrored in daily-planning's scripts/outbound.py
const DRAFT_PATH = /^tasks\/(TASK-\d{4})\/(?!\1\.md$).+\.md$/;

export function outboundFields(text: string): OutboundFields {
  const match = text.match(FRONT);
  if (!match) return {};
  return Object.fromEntries([...match[1].matchAll(/^([a-z_-]+):[ \t]*(.*)$/gm)].map((m) => [m[1], m[2]]));
}

const AFTER = /^## (?:After it's (?:sent|done)|Follow-through)\s*$([\s\S]*?)(?=^## |(?![\s\S]))/mi;
export const afterSending = (text: string) => text.match(AFTER)?.[1].trim() || "";

export const outboundBody = (text: string) => text.match(BODY)?.[2].trim() || "";

// 12 hex digits over the send line and the body between the markers. Mirrors sha() in the workspace's outbound.py,
// so the hash the page shows is the one the sender checks.
export const outboundHash = (text: string) => createHash("sha256").update(`${outboundFields(text).send || ""}\n${outboundBody(text)}`).digest("hex").slice(0, 12);

// What the draft's page renders: its notes, with the outgoing text replaced by a pointer, since the approval panel
// shows that text exactly (rendered once, between the markers it is hashed from).
export function stripFrontMatter(text: string) {
  if (!outboundFields(text).outbound) return text;
  const notes = text.replace(FRONT, "").replace(/^\s*#\s+.+\n/, "").replace(BODY, "*The text that goes out is in the panel above.*").trim();
  return /^## /m.test(notes) ? notes : `## Notes\n\n${notes}`;
}

export function setOutboundFields(text: string, updates: Record<string, string | null>) {
  const match = text.match(FRONT);
  if (!match) throw new Error("This draft has no front matter.");
  const lines = match[1].split("\n");
  for (const [key, value] of Object.entries(updates)) {
    const at = lines.findIndex((line) => line.startsWith(`${key}:`));
    if (value === null) { if (at >= 0) lines.splice(at, 1); }
    else if (at < 0) lines.push(`${key}: ${value.replace(/\n/g, " ")}`);
    else lines[at] = `${key}: ${value.replace(/\n/g, " ")}`;
  }
  return `---\n${lines.join("\n")}\n---\n${text.slice(match[0].length)}`;
}

export function draftFromText(path: string, text: string, modified = 0): OutboundDraft | null {
  const fields = outboundFields(text);
  if (!fields.outbound) return null;
  const rest = text.replace(FRONT, "");
  return { path, fields, sha: outboundHash(text), body: outboundBody(text), title: rest.match(/^#\s+(.+)$/m)?.[1].trim() || path.split("/").pop()!, modified };
}

const readDrafts = fileCache((file, text, { mtimeMs }) => {
  const draft = text.startsWith("---\n") ? draftFromText(file, text, mtimeMs) : null;
  return draft && { file, draft };
});

export async function listOutbound(root: string): Promise<OutboundDraft[]> {
  const files: string[] = [];
  const tasks = join(root, "tasks");
  for (const entry of await readdir(tasks, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !/^TASK-\d{4}$/.test(entry.name)) continue;
    for (const file of await taskFolderFiles(join(tasks, entry.name))) {
      if (!String(file).endsWith(".md") || file === `${entry.name}.md`) continue;
      files.push(join(tasks, entry.name, file));
    }
  }
  return (await readDrafts(files)).map(({ file, draft }) => ({ ...draft, path: relative(root, file).split(sep).join("/") }));
}

function draftFile(root: string, path: string) {
  if (!DRAFT_PATH.test(path) || path.includes("..")) throw new Error("Not an outbound draft path.");
  const absolute = resolve(root, path);
  if (!absolute.startsWith(resolve(root) + sep)) throw new Error("Not an outbound draft path.");
  return absolute;
}

const fill = (command: string[], values: Record<string, string>) => command.map((part) => part.replace(/\{(\w+)\}/g, (all, key) => key in values ? values[key] : all));
const stamp = () => new Date().toLocaleString("sv-SE").replace(" ", "T"); // local time, like outbound.py

async function readDraft(root: string, path: string) {
  const absolute = draftFile(root, path);
  const text = await readFile(absolute, "utf8");
  if (!outboundFields(text).outbound) throw new Error("This file isn't an outbound draft.");
  return { absolute, text };
}

async function refreshed(root: string, path: string) {
  const { text } = await readDraft(root, path);
  return draftFromText(path, text)!;
}

// Records one decision on a draft in the file's turn. `edit` gets the text as it is now and throws to refuse.
async function editDraft(root: string, path: string, edit: (text: string) => string) {
  return withFile(draftFile(root, path), async () => {
    const { absolute, text } = await readDraft(root, path);
    const next = edit(text);
    await writeFile(absolute, next);
    return draftFromText(path, next)!;
  });
}

// The commands run outside the file's turn, so a decision made on `read` holds only while the draft still says that.
const unlessChanged = (read: string, fields: Parameters<typeof setOutboundFields>[1]) => (text: string) => {
  if (text !== read) throw new Error("The draft changed during the readiness check. Read it again.");
  return setOutboundFields(text, fields);
};

async function checkOutbound(root: string, path: string, sha: string) {
  const check = config().outbound.check;
  if (check.length) {
    const [file, ...args] = fill(check, { file: path, sha });
    try {
      await promisify(execFile)(file, args, { cwd: root, timeout: 60_000 });
    } catch (error) {
      const message = (error as { stderr?: string }).stderr?.trim().split("\n").pop();
      throw new Error(message || "The workspace readiness check failed.");
    }
  }
}

// Readiness never grants approval. The separate send action checks the text again.
export async function readyOutbound(root: string, path: string, sha: string) {
  const { text } = await readDraft(root, path);
  if (outboundFields(text).status !== "draft") throw new Error("This draft is no longer in Drafting. Reopen it to see its status.");
  if (sha !== outboundHash(text)) throw new Error("The draft changed. Reopen it and read the new text.");
  if (!outboundBody(text)) throw new Error("The draft has no outgoing text.");
  await checkOutbound(root, path, sha);
  return { draft: await editDraft(root, path, unlessChanged(text, { status: "ready", approved: null, error: null })) };
}

// Approve and send: records the click on the exact text, then runs the configured sender, which checks the hash again.
// With `outbound.approve` the workspace's one command does all of it (check, record, send, follow-through note), the
// same command an agent runs when the user approves the draft in chat; `followedThrough` tells the server not to write
// a second note.
// A finished draft (status draft, nothing it waits on) goes straight to approval: one click runs the readiness
// check, then approves and sends, so the user never has to Mark ready first.
export async function approveOutbound(root: string, path: string, sha: string) {
  const first = await readDraft(root, path);
  const before = outboundFields(first.text);
  if (before.status === "draft" && !before.waits && before.send !== "manual") await readyOutbound(root, path, sha);
  const { text } = await readDraft(root, path);
  const fields = outboundFields(text);
  if (!["ready", "failed"].includes(fields.status)) throw new Error(`This draft is ${fields.status || "not ready"}, so it can't be approved.`);
  if (fields.send === "manual") throw new Error("This draft is sent by hand: copy it, send it, then mark it sent.");
  const approve = config().outbound.approve;
  if (approve.length) return { ...await approveWithCommand(root, path, sha, approve), followedThrough: true };
  const command = config().outbound.send;
  if (!command.length) throw new Error("No sender is configured: set outbound.send in config/viewer.json.");
  const current = outboundHash(text);
  if (current !== sha) {
    return { changed: true, draft: await editDraft(root, path, unlessChanged(text, { status: "ready", approved: null, error: "Changed since you read it; read it again" })) };
  }
  await checkOutbound(root, path, sha);
  await editDraft(root, path, unlessChanged(text, { status: "approved", approved: `${stamp()} sha=${sha} by=viewer`, error: null }));
  let output = "";
  try {
    const [file, ...args] = fill(command, { file: path, sha });
    output = (await promisify(execFile)(file, args, { cwd: root, timeout: 180_000 })).stdout;
  } catch (error) {
    const message = String((error as { stderr?: string }).stderr || (error as Error).message).trim().split("\n").pop() || "The sender failed.";
    await editDraft(root, path, (now) => outboundFields(now).status === "approved" ? setOutboundFields(now, { status: "failed", error: message.slice(0, 300) }) : now);
  }
  return { changed: false, output: output.trim(), draft: await refreshed(root, path), followedThrough: false };
}

// The command owns the front matter: it sets the draft back to ready when the hash is stale (exit 3), records the
// approval, and marks the draft sent or failed. A refusal before it recorded anything comes back as the error.
async function approveWithCommand(root: string, path: string, sha: string, approve: string[]) {
  const [file, ...args] = fill(approve, { file: path, sha, by: "viewer" });
  try {
    const { stdout } = await promisify(execFile)(file, args, { cwd: root, timeout: 240_000 });
    return { changed: false, output: stdout.trim(), draft: await refreshed(root, path) };
  } catch (error) {
    const failure = error as { code?: number; stderr?: string; message: string };
    if (failure.code === 3) return { changed: true, draft: await refreshed(root, path) };
    const draft = await refreshed(root, path);
    if (draft.fields.status === "failed") return { changed: false, output: "", draft };
    throw new Error(String(failure.stderr || failure.message).trim().split("\n").pop() || "The approve command failed.");
  }
}

// Send back: keeps the user's words with the draft, outside the markers, and starts the configured revision run. The
// start is in the file's turn, so a command that can't start is recorded before any other decision on the draft: with
// `revise_error` no page says an agent is revising it.
export async function sendBackOutbound(root: string, path: string, feedback: string) {
  const text = feedback.trim();
  if (!text) throw new Error("Write what should change.");
  const when = stamp().replace("T", " ").slice(0, 16);
  return withFile(draftFile(root, path), async () => {
    const { absolute, text: before } = await readDraft(root, path);
    let next = setOutboundFields(before, { status: "revise", approved: null, error: null, revise_error: null }).replace(/\n*$/, "\n") + `\n## ${config().user}'s feedback, ${when}\n\n${text}\n`;
    await writeFile(absolute, next);
    let started = false;
    if (revises(outboundFields(next).dry_run === "true")) {
      const [file, ...args] = fill(config().outbound.revise, { file: path, feedback: text });
      try {
        await spawnDetached(file, args, root);
        started = true;
      } catch (error) {
        next = setOutboundFields(await readFile(absolute, "utf8"), { revise_error: (error as Error).message.slice(0, 300) });
        await writeFile(absolute, next);
      }
    }
    return { started, draft: draftFromText(path, next)! };
  });
}

export async function dropOutbound(root: string, path: string, sha: string) {
  return { draft: await editDraft(root, path, (text) => {
    if (!["draft", "ready", "failed", "revise"].includes(outboundFields(text).status)) throw new Error("This draft can no longer be dropped.");
    if (sha !== outboundHash(text)) throw new Error("The draft changed. Reopen it and read the new text.");
    return setOutboundFields(text, { status: "dropped", approved: null });
  }) };
}

// For drafts sent by hand (`send: manual`): the user says it went, optionally with its link.
export async function markOutboundSent(root: string, path: string, result: string) {
  const command = config().outbound.mark;
  if (command.length) {
    const [file, ...args] = fill(command, { file: path, result: result || "sent by hand" });
    await promisify(execFile)(file, args, { cwd: root, timeout: 60_000 });
    return { draft: await refreshed(root, path) };
  }
  return { draft: await editDraft(root, path, (text) => setOutboundFields(text, { status: "sent", sent: stamp(), result: result || "sent by hand" })) };
}
