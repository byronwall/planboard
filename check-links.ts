// Link hygiene for planning documents: `npm run links -- [--staged | --fix] [--warm] [--refresh-slack]`.
//   default  report broken repository links, unknown TASK IDs (minus config/retired-tasks.md), files in daily/ other than YYYY-MM-DD.md, and Slack channels or DMs without a name
//   --staged the same report on the git index instead of the working tree, for the pre-commit hook: what another
//            session has not staged can neither fail nor pass a commit
//   --fix    add newly linked Slack channel and DM IDs to config/slack-channels.md as blank entries to fill in
//   --warm   prefetch GitHub/Linear/Jira/Slack titles into the viewer cache and list references that resolve to nothing
//   --refresh-slack  refresh listed and linked Slack channel names using SLACK_TOKEN or config.toml
// Exits 1 when a broken link or unknown task remains, so agents can run it as a final check.
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createLinkMetadataStore, refreshSlackChannels } from "./link-metadata.ts";
import { documentPaths, isExcluded, isViewableDocumentPath, loadConfig, repositoryLinkPath, ROOT } from "./documents.ts";
import { listedDocuments, stagedFiles, workingFiles } from "./staged-files.ts";
import { metadataKey } from "./public/dock.ts";
import { slashListItems } from "./public/markdown.ts";
import { githubSlug, referenceConfig, setConfig } from "./public/config.ts";
import { CONFIG_FILE, configPath, DOC_ROOTS, taskDir, taskFile } from "./public/layout.ts";

// `--staged` reads the settings from the index below, so an unstaged broken file can't stop it.
if (!process.argv.includes("--staged")) setConfig(loadConfig(ROOT));
const args = new Set(process.argv.slice(2));
const unknown = [...args].filter((arg) => !["--staged", "--fix", "--warm", "--refresh-slack"].includes(arg));
const USAGE = "Usage: npm run links -- [--staged | [--fix] [--warm] [--refresh-slack]]";
if (unknown.length) throw new Error(`unknown ${unknown.join(" ")}. ${USAGE}`);
const staged = args.has("--staged");
if (staged && args.size > 1) throw new Error(`--staged only reports. ${USAGE}`);
const CHANNELS = join(ROOT, configPath("slack-channels.md"));
const stripCode = (text: string) => text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "");

const underDocs = (path: string) => DOC_ROOTS.some((folder) => path.startsWith(`${folder}/`));
const workspace = staged ? await stagedFiles(ROOT, (path) => underDocs(path) && /\.(md|txt)$/.test(path)) : workingFiles(ROOT);
if (staged) {
  // The commit's own settings, which may differ from the working tree's that server.ts loaded.
  try { setConfig(JSON.parse(await workspace.read(CONFIG_FILE) || "{}")); }
  catch (error) { throw new Error(`staged ${CONFIG_FILE}: ${(error as Error).message}`); }
}
const { exists } = workspace;

// IDs removed on purpose (config/retired-tasks.md) may still be mentioned historically.
const retired = new Set([...(await workspace.read(configPath("retired-tasks.md"))).matchAll(/^[-*]\s+TASK-(\d{4})\b/gm)].map(([, id]) => id));
const paths = staged
  ? listedDocuments((await Promise.all(DOC_ROOTS.map(workspace.filesUnder))).flat(), isExcluded).filter(isViewableDocumentPath)
  : await documentPaths();
const files = await Promise.all(paths.map(async (path) => ({ path, text: await workspace.read(path) })));
const errors: string[] = [];
const notes: string[] = [];

// Repository links and task IDs must point at files that exist.
for (const { path, text } of files) {
  const prose = stripCode(text);
  for (const [, target] of prose.matchAll(/\]\(([^)\s#]+)/g)) {
    if (target.startsWith("/")) continue;
    const resolved = repositoryLinkPath(path, target);
    if (!/^(daily|tasks|reference|config)\//.test(resolved) || await exists(resolved)) continue;
    // Missing planning documents and assets are broken; other files are usually code in another repository.
    if (/\.(md|txt|png|jpe?g|gif|webp|svg|dot)$/i.test(resolved)) errors.push(`${path}: link to missing ${resolved}`);
    else notes.push(`${path}: ${target} is not in this repository; link it with an absolute path or a GitHub URL`);
  }
  const taskIds = [...prose.matchAll(/(?<![\w/-])TASK-(\d{4})((?:\/#?\d+)*)(?![\w-]|\.\w)/gi)].flatMap(([, id, rest]) => [id, ...slashListItems(rest).map((n) => n.padStart(4, "0"))]);
  for (const id of new Set(taskIds)) {
    if (!retired.has(id) && !await exists(taskFile(`TASK-${id}`))) errors.push(`${path}: TASK-${id} has no ${taskFile(`TASK-${id}`)}`);
  }
}

// A task folder needs its task file, and each other top-level entry (but notes/) must be linked from that task
// or from a document beside it (so the task stays the entry point).
const byPath = new Map(files.map((file) => [file.path, file]));
const byFolder = Map.groupBy(files, (file) => file.path.split("/", 2).join("/"));
for (const id of (await workspace.entries("tasks")).filter((name) => /^TASK-\d{4}$/.test(name))) {
  const parent = byPath.get(taskFile(id));
  if (!parent) { errors.push(`${taskDir(id)}: no ${taskFile(id)}; move its files into another task or restore the task`); continue; }
  const siblings = (byFolder.get(taskDir(id)) || []).filter((file) => file !== parent);
  for (const entry of await workspace.entries(taskDir(id))) {
    if (entry.startsWith(".") || entry === `${id}.md` || entry === "notes") continue;
    const names = [entry, encodeURI(entry)];
    const linked = names.some((name) => parent.text.includes(name) || siblings.some((file) => file.path !== `${taskDir(id)}/${entry}` && file.text.includes(name)));
    if (!linked) errors.push(`${taskDir(id)}/${entry}: not linked from ${taskFile(id)} or a document beside it`);
  }
}

// daily/ holds one plan per day, daily/YYYY-MM-DD.md: progress lives on the task (status and `## Updates`), documents in its folder.
for (const path of await workspace.filesUnder("daily")) {
  if (basename(path).startsWith(".")) continue;
  if (/^daily\/\d{4}-\d{2}-\d{2}\.md$/.test(path)) continue;
  errors.push(`${path}: daily/ holds only daily/YYYY-MM-DD.md plans; move this to its task with npm run move -- ${path} TASK-NNNN`);
}

// Every linked Slack channel and DM needs a name in config/slack-channels.md: `- C…: #channel` or `- D…: @Person`.
let channelText = await workspace.read(configPath("slack-channels.md"));
const linked = new Map<string, number>();
for (const { text } of files) for (const [, id] of text.matchAll(/slack\.com\/archives\/([CDG][A-Z0-9]{8,})/g)) linked.set(id, (linked.get(id) || 0) + 1);
if (args.has("--refresh-slack")) {
  try {
    const refreshed = await refreshSlackChannels(ROOT, channelText, [...linked.keys()].filter((id) => !id.startsWith("D")));
    await writeFile(CHANNELS, refreshed);
    channelText = refreshed;
    notes.push("Refreshed Slack channel names in config/slack-channels.md.");
  } catch (error) {
    errors.push(`Slack channel refresh failed; existing names preserved: ${error instanceof Error ? error.message : "lookup failed"}`);
  }
}
const listed = new Map([...channelText.matchAll(/^[-*][ \t]*`?([CDG][A-Z0-9]{8,})`?[ \t]*:[ \t]*(#[\w.-]+|@[^\n]*[^\s])?/gm)].map(([, id, name]) => [id, name || ""]));
const unlisted = [...linked.keys()].filter((id) => !listed.has(id));
if (unlisted.length && args.has("--fix")) {
  await writeFile(CHANNELS, `${channelText.trimEnd()}\n${unlisted.map((id) => `- ${id}:`).join("\n")}\n`);
  notes.push(`Added ${unlisted.length} Slack channel or DM ID(s) to config/slack-channels.md; look each up in Slack and fill in its #channel or @Person.`);
} else if (unlisted.length) {
  notes.push(`Slack channels or DMs missing from config/slack-channels.md; look each up in Slack and add it as - ID: #channel or - ID: @Person (--fix adds blank entries): ${unlisted.join(", ")}`);
}
const unnamed = [...linked.keys()].filter((id) => listed.has(id) && !listed.get(id));
if (unnamed.length) notes.push(`Slack channels or DMs without a #channel or @Person name (${unnamed.length}): ${unnamed.sort((a, b) => linked.get(b)! - linked.get(a)!).map((id) => `${id} (${linked.get(id)} links)`).join(", ")}`);

// Warm the same cache the viewer reads, and surface references the source systems don't recognise.
if (args.has("--warm")) {
  // Same conventions the viewer auto-links, from config/viewer.json: bare #1234 is the default repo, <repo>#1234 a named one, <PREFIX>-1 a tracker.
  const refs = referenceConfig();
  const bare = (text: string) => [
    ...(refs.defaultSlug ? [...text.matchAll(/(?:^|[^\w&/#])#(\d{3,})\b/g)].map(([, n]) => `github:${refs.defaultSlug}#${n}`) : []),
    ...[...text.matchAll(new RegExp(`(?:^|[^\\w/-])${refs.ownerPattern}(${refs.repoNames})#(\\d+)\\b`, "gi"))].flatMap(([, repo, n]) => githubSlug(refs.repos[repo.toLowerCase()]) ? [`github:${githubSlug(refs.repos[repo.toLowerCase()])}#${n}`] : []),
    ...refs.trackers.flatMap((tracker) => [...text.matchAll(new RegExp(`(?<![\\w/-])${tracker.prefix}-(\\d+)(?![\\w-]|\\.\\w)`, "g"))].map(([, n]) => `${tracker.service}:${tracker.prefix}-${n}`)),
  ];
  const keys = [...new Set(files.flatMap(({ text }) => [...[...text.matchAll(/https:\/\/[^\s)>\]"'`]+/g)].map(([href]) => metadataKey(href)), ...bare(stripCode(text).replace(/\[[^\]]*\]\([^)]*\)/g, "").replace(/`[^`\n]*`/g, ""))]).filter(Boolean))];
  const found = await createLinkMetadataStore(ROOT)(keys);
  const missing = keys.filter((key) => !found[key] && !key.startsWith("slack:"));
  notes.push(`Link metadata cached for ${Object.keys(found).length} of ${keys.length} external references.`);
  const strayPulls = refs.defaultSlug ? missing.filter((key) => key.startsWith(`github:${refs.defaultSlug}#`)) : [];
  if (strayPulls.length) notes.push(`Bare #numbers with no ${refs.defaultRepo} PR (write other repositories as <repo>#1234): ${strayPulls.map((key) => key.split("#")[1]).join(", ")}`);
  const others = missing.filter((key) => !strayPulls.includes(key));
  if (others.length) notes.push(`Unresolved (typo, no access, or deleted): ${others.join(", ")}`);
}

for (const line of errors) console.log(`error  ${line}`);
for (const line of notes) console.log(`note   ${line}`);
if (!errors.length) console.log(`ok     ${files.length} documents, no broken repository links or unknown tasks`);
process.exit(errors.length ? 1 : 0);
