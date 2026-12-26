import { gitBin } from "./git-bin.ts";
import { DRAFT_MOVES, stepFamilies, stepReference, unknownStepKind } from "./steps.ts";
import { routineDefinitions, routineErrors, scheduleErrors } from "./routines.ts";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { access } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CHOICE_KINDS, EDITABLE_KINDS, OUTBOUND_KINDS, documentActions, isSettled, misplacedActions, parseWorkBreakdown, stalledTaskReason, type WorkNode } from "./public/actions.ts";
import { markdownFenceWarnings, parseUpdates } from "./public/markdown.ts";
import { isViewableDocumentPath, parseChunks, parseTaskDocument, ROOT } from "./server.ts";
import { config, setConfig } from "./public/config.ts";
import { CONFIG_FILE, isTaskFile, taskDir, taskFile, taskOfPath } from "./public/layout.ts";
import { screenErrors } from "./public/mockups.ts";
import { outboundBody, outboundFields } from "./outbound.ts";
import { taskTrees } from "./space.ts";

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const YOURS = new Set(["decision", "byron", ...CHOICE_KINDS]);
// Things that only mean something inside this workspace, which a reader in Jira, Slack or GitHub can't follow: task
// and step IDs, workspace paths (the layout's roots plus `tmp/`), and home-directory paths.
const LOCAL_REFERENCE = /\bTASK-\d{4}\b|\bW\d+\.\d+\b|(?<![\w/.])(?:tasks|daily|reference|config|tmp)\/[\w.-]|\/Users\/|(?<![\w])~\//g;
export const localReferences = (body: string) => [...new Set(body.match(LOCAL_REFERENCE) || [])];
// The PR targets the workspace's outbound.py sender can parse.
const PR_TARGET = /^(?:(?:[\w.-]+\/)?[\w.-]+)?#\d+$|^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+(?:[/?#].*)?$/;

// References a reader has to look up: issue and task keys (ABC-123), PRs (#12, repo#12), steps (W1.2), commits (repo@sha).
const REFERENCE = /\b[A-Z][A-Z0-9]+-\d+\b|(?:\b[\w.-]+)?#\d+\b|\bW\d+(?:\.\d+)*\b|\b[\w.-]+@[0-9a-f]{7,40}\b/g;
const FILLER = new Set("a an and or the to of on in at by for from with is are be it its this that as once then now not".split(" "));

// The references in a step title or diagram label that come without enough words to say what they are: fewer than two
// words per reference, after dropping the references themselves, link targets and filler words. Empty when grounded.
export function ungroundedReferences(text: string): string[] {
  const plain = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  const references = plain.match(REFERENCE) || [];
  const words = plain.replace(REFERENCE, " ").match(/[A-Za-z][A-Za-z0-9'’-]*/g)?.filter(word => !FILLER.has(word.toLowerCase())) || [];
  return words.length >= 2 * references.length ? [] : references;
}

// Content a step points at by number or count, which a reader has to go find: “question 8”, “item 10”, “the nine
// questions”, “the four open findings”. Text inside a link's label is already found, and so is a number right after a
// link or reference that says whose it is (“[checklist](c.md) item 1”, “#2504 question 2”).
const COUNTED = "(?:\\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
const POINTED = new RegExp(`\\b(?:questions?|items?|findings?|options?|points?) \\d+\\b|\\bthe ${COUNTED} (?:[\\w'’"“”-]+ ){0,3}?(?:questions|items|findings|options|points|leftovers|asks)\\b`, "i");
export function unlinkedContent(title: string) {
  const plain = title.replace(/!?\[[^\]]*\]\([^)]*\)/g, " \u0000 ").replace(REFERENCE, " \u0000 ");
  return plain.replace(new RegExp(`\u0000\\s*,?\\s*(?:${POINTED.source})`, "gi"), " ").match(POINTED)?.[0] || "";
}

const GROUNDING_HINT = "give each reference two or three words saying what it is (“#2282 lost Settings save reply”, “OPS-557 · role can't read data”)";

function groundingProblem(label: string) {
  const bare = ungroundedReferences(label);
  return bare.length ? `“${label}” names ${bare.join(", ")} without saying what ${bare.length > 1 ? "they are" : "it is"}; ${GROUNDING_HINT}` : "";
}

// Generated-sounding copy in a diagram's headings: the drawing describing itself or its own layout, notes from the
// brief that leaked into the text, filler and hedges. Each pattern is narrow on purpose (a data "row", an "API key",
// a "Hero Journey" product name all pass), so a hit is nearly always a line a reader would rewrite.
const VOICE_PATTERNS: [string, RegExp][] = [
  ["points at the drawing instead of saying something", /\b(?:this|the|each|every|next|previous|other) (?:diagram|chart|figure|drawing|picture|graphic|visual|slide)s?\b|\b(?:diagram|figure|chart)s? \d+\b|\b\d{1,2}(?: and \d{1,2})? shows?\b|\b(?:the|these|red|green|amber|gr[ae]y) (?:boxes|arrows|lanes) (?:show|mean)\b/i],
  ["narrates the layout", /\b(?:up top|down below|(?:at|on|along) the (?:top|bottom|left|right)|(?:from )?left to right|(?:from )?top to bottom|happy path (?:first|on top|up top)|then the (?:edge|corner) cases|(?:shown|listed|drawn|laid out) (?:here|below|above)|(?:breaks?|fails?|go(?:es)?|is|are|sits?|follows?|comes?) (?:above|below)(?=\s*(?:[,;.:]|$)))/i],
  ["reads like notes from the brief", /\b(?:at a glance|tl;?dr|(?:key |the |one )?takeaways?|in (?:\w+'s|my|your|their) voice|plain(?:er)? (?:language|wording)|as requested|per the brief|for the reader|what (?:you|everybody|everyone|readers?) (?:needs?|should) (?:to )?know|(?:an )?overview of|here's|here (?:is|are)|(?:this|it) (?:shows|illustrates|depicts|visuali[sz]es|highlights|summari[sz]es)|(?:illustrat|depict|visuali[sz])(?:es|ing|ed))\b/i],
  ["uses filler", /\b(?:key (?:takeaways?|points?|insights?|flows?|concepts?|ideas?|findings?|players?|aspects?|elements?|considerations?|moments?)|comprehensive\w*|seamless\w*|robust(?:ly|ness)?|holistic\w*|leverag(?:e|es|ed|ing)|streamlin\w*|utili[sz]\w*|high-level|deep dive|delve\w*|crucial(?:ly)?|pivotal|myriad|nuanced)\b/i],
  ["hedges", /\b(?:potentially|arguably|essentially|basically|somewhat|generally speaking|it (?:seems|appears)|may (?:potentially|possibly)|might possibly|could potentially|to some extent)\b/i],
];
const VOICE_HINT = "say the finding itself, as you'd tell a teammate (“Models deployed before Sep 15 have no identity marker, and teardown refuses them”, not “The happy path first, then the three edge cases that break it”)";

// What reads as generated in one heading (title, subtitle, group title or legend entry): each problem and the words
// that matched. Empty when it reads as written.
export function voiceProblems(text: string): string[] {
  return VOICE_PATTERNS.flatMap(([problem, pattern]) => {
    const hit = text.match(pattern);
    return hit ? [`${problem} (“${hit[0]}”)`] : [];
  });
}

// Every title, subtitle, box, group, edge label and note in a .draft diagram says what its references are, and its
// headings (title, subtitle, group titles, legend) don't read as generated.
export function diagramErrors(source: string): string[] {
  const errors: string[] = [];
  source.split("\n").forEach((line, index) => {
    const match = line.match(/^\s*[+\-~.]?(diagram|subtitle|node|group|edge|note|footnote|legend)\b[^"]*("(?:[^"\\]|\\.)*")/);
    if (!match) return;
    let label: string;
    try { label = JSON.parse(match[2]).replaceAll("\n", " "); } catch { return; }
    const problem = match[1] !== "legend" && groundingProblem(label);
    if (problem) errors.push(`line ${index + 1}: ${problem}.`);
    const voice = ["diagram", "subtitle", "group", "legend"].includes(match[1]) ? voiceProblems(label) : [];
    if (voice.length) errors.push(`line ${index + 1}: ${match[1]} “${label}” ${voice.join(" and ")}; ${VOICE_HINT}.`);
  });
  return errors;
}

// Steps (work-breakdown lines with an optional {kind, size}): known kinds, waiting only on others, choices made of
// options with one default, sizes on tasks created since steps.requireSizeFrom, references that say what they are on
// tasks created since steps.groundReferencesFrom, no banned words in prompts.
export function stepErrors(task: { created: string } | undefined, nodes: Pick<WorkNode, "id" | "title" | "status" | "kind" | "size" | "flags" | "parent">[], prompts: { title: string; prompt: string }[]): string[] {
  const errors: string[] = [];
  const { requireSizeFrom = "", groundReferencesFrom = "", forbiddenInPrompts = [] } = config().steps;
  const enforce = (from: string) => from && task && task.created >= from;
  const ground = enforce(groundReferencesFrom), requireSize = enforce(requireSizeFrom);
  for (const { node, children, choice, option, standalone } of stepFamilies(nodes)) {
    const problem = ground && groundingProblem(node.title);
    if (problem) errors.push(`${node.id}: ${problem}, so the step reads on its own.`);
    const pointed = ground && !isSettled(node.status) && unlinkedContent(node.title);
    if (pointed) errors.push(`${node.id}: “${node.title}” points at “${pointed}” without a link; link the section or file that holds it (\`[${pointed}](#questions-for-byron)\`), so the step opens on it.`);
    if (unknownStepKind(node.kind)) errors.push(`${node.id}: unknown step kind “${node.kind}”. Use one of: ${EDITABLE_KINDS.join(", ")}.`);
    if (node.status === "waiting" && YOURS.has(node.kind)) errors.push(`${node.id}: [waiting] means waiting on someone else; a ${node.kind} step waits on you, so write it [open].`);
    if (choice) {
      if (children.length < 2 || children.some((child) => !child.flags.includes("option"))) errors.push(`${node.id}: a choice needs two or more children marked {option}.`);
      if (node.status !== "completed" && children.filter((child) => child.flags.includes("recommended")).length !== 1) errors.push(`${node.id}: mark exactly one option {option, recommended}.`);
    }
    // The same rule that lets Steps work an option (heldByChoice): a decided pick-one leaves one option not deferred.
    if (node.kind === "pick-one" && node.status === "completed" && children.filter((child) => child.status !== "deferred").length > 1) errors.push(`${node.id}: the choice is completed but its options are undecided; mark the ones you did not pick [deferred] {option, not picked}.`);
    if (requireSize && standalone && !option && !node.size && !children.length) errors.push(`${node.id}: open steps in tasks created since ${requireSizeFrom} need a size: {kind, S|M|L}.`);
  }
  for (const word of forbiddenInPrompts) for (const action of prompts) if (action.prompt.includes(word)) errors.push(`Action “${action.title}” names ${word}; use the workspace's helper instead.`);
  return errors;
}

// An outbound draft's front matter, and whether its step agrees: a sent draft's step is completed, and a completed
// step's draft is sent or dropped.
export function draftErrors(path: string, text: string, taskMarkdown: string | null, fields = outboundFields(text)): string[] {
  const { outbound, status, target = "", step = "" } = fields;
  if (!outbound) return [];
  const errors: string[] = [];
  // Lint has always accepted do-all here, though Steps treats it as a group.
  if (outbound !== "do-all" && !OUTBOUND_KINDS.has(outbound)) errors.push(`unknown outbound kind “${outbound}”.`);
  const move = DRAFT_MOVES.get(status);
  if (!move) errors.push(`outbound status must be one of ${[...DRAFT_MOVES.keys()].join(", ")}.`);
  const closed = move?.[0] === null;
  const local = closed ? [] : localReferences(outboundBody(text));
  if (local.length) errors.push(`the text that goes out names workspace-only things a reader can't follow (${local.map((r) => `“${r}”`).join(", ")}); say what each one is in words, or drop it.`);
  if (["pr-comment", "review-request"].includes(outbound) && !PR_TARGET.test(target.trim())) errors.push(`target “${target}” isn't a PR the sender can parse: #2233, orbit#392 or https://github.com/acme/atlas/pull/2233.`);
  const [, task, id] = stepReference(step);
  if (!task) { errors.push("outbound drafts name their step: `step: TASK-0000 W1.2`."); return errors; }
  if (!path.startsWith(`${taskDir(task)}/`) || isTaskFile(path)) errors.push(`its step ${task} ${id} belongs to another task's folder.`);
  if (taskMarkdown === null) { errors.push(`its step names ${task}, which has no task file.`); return errors; }
  const node = parseWorkBreakdown(taskMarkdown.match(/^## Work breakdown\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] || "").nodes.find(n => n.id === id);
  if (!node) errors.push(`its step ${task} ${id} isn't in that task's work breakdown.`);
  else if (status === "sent" && node.status !== "completed") errors.push(`the draft is sent but ${task} ${id} is ${node.status}; mark the step completed.`);
  else if (node.status === "completed" && !closed) errors.push(`${task} ${id} is completed but its draft is ${status}; mark the draft sent or dropped.`);
  return errors;
}

function taskSections(body: string) {
  const chunks = parseChunks(body);
  const work = parseWorkBreakdown(chunks.find(chunk => /^work breakdown$/i.test(chunk.title))?.markdown || "");
  const updates = chunks.find(chunk => /^updates$/i.test(chunk.title));
  return { work, updates };
}

// A completed task is a closed record; new work belongs in a live task. Given a task at HEAD and in the commit, plus the
// assets the commit adds under its folder, say what the commit piles onto a task that was already completed: dated
// updates, steps that aren't completed or deferred, and assets other than saved notes. Reopening the task (any other
// status) or retiring it (the `retired` tag arrives) is the deliberate way to touch one, so neither warns. A warning
// never blocks the commit: a late closing note can be right, but it should be a choice.
export function completedTaskWarnings(path: string, before: string | null, after: string | null, addedAssets: string[] = []): string[] {
  if (!before || !after) return [];
  const read = (markdown: string) => {
    const { task, body } = parseTaskDocument(path, markdown);
    const { work, updates: section } = taskSections(body);
    const updates = parseUpdates(section?.markdown || "").entries.map((entry) => `${entry.date} ${entry.title}`.trim());
    const open = work.nodes.filter((node) => !isSettled(node.status)).map((node) => node.id);
    return { task, updates, open };
  };
  let old, now;
  try { old = read(before); now = read(after); } catch { return []; }
  if (old.task.status !== "completed" || now.task.status !== "completed") return [];
  if (now.task.tags.includes("retired") && !old.task.tags.includes("retired")) return [];
  const updates = now.updates.filter((entry) => !old.updates.includes(entry));
  const open = now.open.filter((id) => !old.open.includes(id));
  const assets = addedAssets.filter((asset) => !/\/notes\//.test(asset));
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const added = [
    updates.length && `${plural(updates.length, "dated update")} (${updates.map((entry) => entry.slice(0, 60)).join("; ")})`,
    open.length && `${plural(open.length, "open step")} (${open.join(", ")})`,
    assets.length && `${plural(assets.length, "asset")} (${assets.slice(0, 3).map((asset) => asset.split("/").slice(2).join("/")).join(", ")}${assets.length > 3 ? ", …" : ""})`,
  ].filter(Boolean);
  if (!added.length) return [];
  return [`${now.task.id} is completed, but this commit adds ${added.join(", ")}. Put new work in a new or live task and link it from here, or reopen this one; retiring it with a \`retired\` tag is fine.`];
}

export function planningErrors(path: string, markdown: string): string[] {
  try {
    const parsed = isTaskFile(path) ? parseTaskDocument(path, markdown) : undefined;
    const { work, updates } = taskSections(parsed?.body ?? markdown);
    const errors = [...routineErrors(path, markdown), ...screenErrors(path, markdown), ...work.warnings, ...markdownFenceWarnings(markdown)];
    const body = parsed?.body ?? markdown;
    const actions = documentActions(body, path);
    if (misplacedActions(body, path).length) errors.push("a task keeps its actions under “## Next actions”, and Steps does not read “## Next steps”; rename the heading.");
    for (const action of actions) {
      if (action.workItem && !work.nodes.some(node => node.id === action.workItem)) {
        errors.push(`Action “${action.title}” references missing or invalid work item ${action.workItem}.`);
      }
    }
    if (parsed) {
      const stalled = stalledTaskReason(parsed.task.status, actions, work);
      if (stalled) errors.push(stalled);
      for (const ref of (parsed.task.refs || []).filter((entry) => !entry.href)) errors.push(`${ref.role} names “${ref.ref}”${ref.steps.length ? ` (step ${ref.steps.join(", ")})` : ""}, which isn't a reference the viewer can link; write #123, repo#123, a tracker key from config/viewer.json trackers, or a full URL.`);
      errors.push(...stepErrors(parsed.task, work.nodes, actions));
      if (updates) errors.push(...parseUpdates(updates.markdown).warnings);
    }
    return errors;
  } catch (error) {
    return [messageOf(error)];
  }
}

// Select the file list and the reader together. A staged draft must use its task's staged text too.
async function planningInput(args: string[], root: string) {
  const staged = args.length === 1 && args[0] === "--staged";
  if (!staged && args.some(arg => arg.startsWith("--"))) {
    throw new Error("Usage: npm run lint -- [planning Markdown paths | --staged]");
  }
  const git = async (argv: string[]) => (await promisify(execFile)(gitBin(), argv, { cwd: root, maxBuffer: 16 * 1024 * 1024 }).catch(error => {
    throw /not a git repository/.test(error.stderr) ? new Error("not a git repository; run planboard init") : error;
  })).stdout;
  const paths = async (...argv: string[]) => (await git(argv)).split("\0").filter(Boolean);
  // Synchronous inside, as in staged-files.ts: a round trip through the thread pool for each file cost more than the check.
  const read = async (path: string) => staged ? git(["show", `:${path}`]) : readFileSync(resolve(root, path), "utf8");
  const head = (path: string) => git(["show", `HEAD:${path}`]).catch(() => null);
  const renamedFrom = new Map<string, string>();
  const named = args.length > 0 && !staged;
  let listed: string[];
  if (named) listed = args.map(path => relative(root, resolve(root, path)).replaceAll("\\", "/"));
  else if (!staged) listed = await paths("ls-files", "--cached", "--others", "--exclude-standard", "-z");
  else {
    const fields = await paths("diff", "--cached", "--name-status", "-M", "--diff-filter=ACMR", "-z");
    listed = [];
    // A rename has two paths. Keep the old path so a move can carry existing errors.
    for (let i = 0; i < fields.length;) {
      const status = fields[i++];
      if (status.startsWith("R")) {
        const from = fields[i++];
        renamedFrom.set(fields[i], from);
      }
      listed.push(fields[i++]);
    }
  }
  return { staged, named, listed, read, head, paths, renamedFrom };
}

type PlanningInput = Awaited<ReturnType<typeof planningInput>>;

async function stagedWarnings({ listed, paths, read, head }: PlanningInput) {
  const added = await paths("diff", "--cached", "--name-only", "--diff-filter=A", "-z");
  const assetsOf = Map.groupBy(added.filter(path => !isTaskFile(path)), taskOfPath);
  assetsOf.delete(""); // Outside a task folder.
  const ids = new Set([...listed.filter(isTaskFile).map(taskOfPath), ...assetsOf.keys()]);
  const warnings: string[] = [];
  for (const id of ids) {
    const path = taskFile(id);
    const [before, after] = await Promise.all([head(path), read(path).catch(() => null)]);
    for (const warning of completedTaskWarnings(path, before, after, assetsOf.get(id))) warnings.push(`${path}: ${warning}`);
  }
  return warnings;
}

// On a rename only local errors can carry over. Check the draft against the task in its new folder.
async function checkFile(path: string, { read, head, renamedFrom }: PlanningInput) {
  const source = await read(path);
  const diagram = path.endsWith(".draft");
  const check = diagram ? diagramErrors : (text: string) => planningErrors(path, text);
  let errors = check(source);
  const from = renamedFrom.get(path);
  if (from && errors.length) {
    const previous = new Set(check(await head(from) ?? ""));
    errors = errors.filter(error => !previous.has(error));
  }
  if (diagram) return errors;
  const fields = outboundFields(source);
  if (fields.outbound) {
    const task = stepReference(fields.step || "")[1];
    const markdown = task ? await read(taskFile(task)).catch(() => null) : null;
    errors.push(...draftErrors(path, source, markdown, fields));
  }
  return errors;
}

export async function checkPlanning(args: string[], root = ROOT) {
  const input = await planningInput(args, root);
  const { staged, named, listed } = input;
  // The commit's own settings: an unstaged edit to the settings file must neither fail nor pass it.
  // With none in the index, the defaults the command started with stand.
  const settings = staged ? await input.read(CONFIG_FILE).catch(() => "") : "";
  if (settings) {
    try { setConfig(JSON.parse(settings)); }
    catch (error) { throw new Error(`staged ${CONFIG_FILE}: ${messageOf(error)}`); }
  }
  // The older layout (tasks/TASK-NNNN.md, -assets folders, daily/YYYY/MM/DD/, plans/, viewer.config.json) is not read at all.
  const old = listed.find((path) => /^tasks\/TASK-\d{4}(\.md|-assets\/)|^daily\/\d{4}\/|^plans\/|^viewer\.config\.json$/.test(path))
    || (await access(resolve(root, "viewer.config.json")).then(() => "viewer.config.json", () => ""));
  // A commit still has to go through, because migrate --write needs a clean tree: staged checks warn and pass.
  if (old) {
    const message = `${old}: this workspace uses the older folder layout. Run planboard migrate, fix what it lists, then planboard migrate --write.`;
    return staged ? { files: 0, errors: [], warnings: [`${message} Nothing staged was checked.`] } : { files: 0, errors: [message], warnings: [] };
  }
  const errors: string[] = [];
  // A folder under tasks/ that holds its own .git is a working tree, not task content: git lists it untracked as `dir/`
  // and stages a clone as a gitlink to a commit nobody else has. The full run and the commit hook both catch it.
  const checkouts = staged
    ? (await input.paths("ls-files", "-s", "-z", "--", "tasks")).filter(line => line.startsWith("160000 ")).map(line => line.split("\t")[1])
    : named ? [] : listed.filter(path => path.startsWith("tasks/") && path.endsWith("/")).map(path => path.slice(0, -1));
  for (const path of checkouts) errors.push(`${path}: is a checkout (it holds .git), not task content. Move it to tmp/${path}/, which git ignores and the viewer never reads, and say in the run folder how you made it.`);
  const unique = [...new Set(listed)];
  const paths = unique.filter(path => path.endsWith(".md") && isViewableDocumentPath(path));
  // Diagrams are checked when they are staged or named, so a diagram you touch gets grounded and old ones don't fail
  // the full-corpus run.
  const diagrams = args.length && config().steps.groundReferencesFrom ? unique.filter(path => path.endsWith(".draft")) : [];
  const files = [...diagrams, ...paths];
  if (named && files.length !== unique.length) throw new Error("Pass authored Markdown paths under daily/, tasks/ or reference/ (outside the folders config/viewer.json excludes).");
  for (const path of files) {
    try {
      for (const error of await checkFile(path, input)) errors.push(`${path}: ${error}`);
    } catch (error) {
      // A tracked file moved or deleted without staging is no longer authored content.
      const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
      if (missing && !args.length) continue;
      errors.push(`${path}: ${missing ? "file not found" : messageOf(error)}`);
    }
  }
  const workspacePaths = staged ? await input.paths("ls-files", "--cached", "-z", "--", "reference")
    : named ? await input.paths("ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "reference") : listed;
  const indexes = [...new Set(workspacePaths)].filter(path => /^reference\/[^/]+\/README\.md$/.test(path) && isViewableDocumentPath(path));
  const definitions = routineDefinitions(await Promise.all(indexes.map(async path => ({ path, contents: await input.read(path).catch(() => "") }))));
  for (const { path, message } of scheduleErrors(definitions)) errors.push(`${path}: ${message}`);
  const warnings = staged ? await stagedWarnings(input) : [];
  if (!args.length) {
    // Only names, never sizes: the full run stays fast.
    const finished = (await taskTrees(root)).filter(tree => tree.status === "completed").length;
    if (finished) warnings.push(`tmp/tasks/: ${finished} completed ${finished === 1 ? "task still has" : "tasks still have"} working trees. Run planboard space to see their size and what looks safe to remove.`);
  }
  return { files: files.length, errors, warnings };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await checkPlanning(process.argv.slice(2));
    for (const error of result.errors) console.error(`error  ${error}`);
    for (const warning of result.warnings) console.error(`warn   ${warning}`);
    if (!result.errors.length) console.log(`ok     ${result.files} planning files, no task, work-breakdown, action-reference or bare-reference errors`);
    process.exitCode = result.errors.length ? 1 : 0;
  } catch (error) {
    console.error(`error  ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
