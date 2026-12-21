import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheEntries, fields, isRecord, nullable, num, recordOrEmpty, str } from "./json-guards.ts";
import { fillPrompt } from "./prompts.ts";
import type { config } from "./public/config.ts";
import { localDayStart } from "./public/dates.ts";

type Settings = ReturnType<typeof config>["summaries"];
type Sentence = { text: string; at: number; model: string | null };
type Usage = {
  model: string | null; inputTokens: number | null; outputTokens: number | null; cacheTokens: number | null; costUsd: number | null;
};
const noUsage: Usage = { model: null, inputTokens: null, outputTokens: null, cacheTokens: null, costUsd: null };
const metric = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const parseJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

class OutputError extends Error {
  usage: Usage;
  constructor(message: string, usage: Usage) {
    super(message);
    this.usage = usage;
  }
}

export function parseSummaryOutput(stdout: string) {
  const output = stdout.trim();
  let answer: unknown = output;
  let usage = noUsage;
  if (/^[{\[]/.test(output)) {
    const object = parseJson(output);
    if (isRecord(object) && ("result" in object || object.type === "result" || object.is_error === true)) {
      const tokens = recordOrEmpty(object.usage);
      const read = metric(tokens.cache_read_input_tokens), created = metric(tokens.cache_creation_input_tokens);
      usage = {
        model: Object.keys(recordOrEmpty(object.modelUsage))[0] ?? null,
        inputTokens: metric(tokens.input_tokens), outputTokens: metric(tokens.output_tokens),
        cacheTokens: read === null && created === null ? null : (read ?? 0) + (created ?? 0),
        costUsd: metric(object.total_cost_usd),
      };
      if (object.is_error === true) throw new OutputError("Summarizer reported an error", usage);
      answer = object.result;
    } else {
      answer = undefined;
      for (const line of output.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const event = parseJson(line);
        if (!isRecord(event)) throw new OutputError("Invalid summarizer JSON output", usage);
        const item = recordOrEmpty(event.item);
        if (event.type === "item.completed" && item.type === "agent_message") answer = item.text;
        if (event.type === "turn.completed") {
          const tokens = recordOrEmpty(event.usage);
          usage = { ...noUsage, inputTokens: metric(tokens.input_tokens), outputTokens: metric(tokens.output_tokens), cacheTokens: metric(tokens.cached_input_tokens) };
        }
        if (event.type === "turn.failed") throw new OutputError("Summarizer turn failed", usage);
      }
    }
  }
  const first = typeof answer === "string" ? answer.trim().split(/\r?\n/, 1)[0] : "";
  const text = first.replace(/^["'“‘]+|["'”’]+$/g, "").trim()
    .replace(/^sentence:\s*/i, "").replace(/^["'“‘]+|["'”’]+$/g, "").trim().replace(/\s+/g, " ");
  if (!text) throw new OutputError("Summarizer returned no sentence", usage);
  return { text: [...text].slice(0, 240).join(""), ...usage };
}

type Exec = (command: string[], prompt: string, options: { cwd: string; signal: AbortSignal }) => Promise<string>;
const execSummary: Exec = ([bin, ...args], prompt, { cwd, signal }) => new Promise((resolve, reject) => {
  const child = spawn(bin, args, { cwd, signal, killSignal: "SIGKILL", stdio: "pipe" });
  let stdout = "", stderr = "", stdinError: Error | undefined;
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  child.on("error", reject);
  child.stdin.on("error", error => { stdinError = error; });
  child.on("close", (code, signal) => {
    if (code !== 0) reject(new Error(stderr.trim() || `Summarizer exited with ${code ?? signal}`));
    else if (stdinError) reject(stdinError);
    else resolve(stdout);
  });
  child.stdin.end(prompt);
});

type RunnerOptions = {
  exec?: Exec; timeoutMs?: number; concurrency?: number; firstPauseMs?: number; maxPauseMs?: number;
  now?: () => number; log?: Pick<Console, "info" | "warn">;
};

export function createSummaryRunner({
  exec = execSummary, timeoutMs = 60_000, concurrency = 2, firstPauseMs = 60_000,
  maxPauseMs = 30 * 60_000, now = Date.now, log = console,
}: RunnerOptions = {}) {
  let running = 0, failures = 0, pausedUntil = 0, pauseMs = 0;
  const waiting: (() => void)[] = [];
  const paused = () => now() < pausedUntil;
  async function run(command: string[], prompt: string, cwd: string, start = () => true) {
    if (paused()) return;
    if (running < concurrency) running++;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try {
      if (paused() || !start()) return;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Summarizer timed out after ${timeoutMs / 1000}s`));
            controller.abort();
          }, timeoutMs);
        });
        const result = parseSummaryOutput(await Promise.race([deadline, exec(command, prompt, { cwd, signal: controller.signal })]));
        if (pauseMs) log.info("State sentence calls resumed");
        failures = pausedUntil = pauseMs = 0;
        return result;
      } catch (error) {
        if (++failures >= 3) {
          const first = !pauseMs;
          pauseMs = Math.min(first ? firstPauseMs : pauseMs * 2, maxPauseMs);
          pausedUntil = now() + pauseMs;
          if (first) log.warn(`State sentence calls paused for ${pauseMs / 1000}s after repeated failures`);
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  }
  return { run, paused };
}

type Stream = {
  id: string; title: string; state: string; stoppedAt: number | null; doneAt?: number | null;
  recap?: string; closing?: string; question?: { ask: string }; sinceCommand?: string[];
  keys?: { kind: string; id: string; label?: string }[];
  steps?: { id: string; title: string; status: string }[];
};

function summaryPrompt(root: string, row: Stream) {
  const pulls = (row.keys ?? []).filter(key => key.kind === "pr").map(({ id, label }) => label ? `${id} ${label}` : id);
  const steps = row.steps ?? [];
  const current = steps.find(step => step.status === "current");
  return fillPrompt(root, "state-sentence", {
    title: row.title, state: row.doneAt != null ? "done" : row.state, recap: row.recap || row.closing || "",
    question: row.question?.ask ?? "", since: row.sinceCommand?.join(", ") || "nothing",
    pulls: pulls.length + (pulls.length ? `: ${pulls.join(", ")}` : ""),
    steps: `${steps.filter(step => step.status === "done").length} of ${steps.length} done; current: ${current ? `${current.id} ${current.title}` : "none"}`,
  });
}

const keepFor = 14 * 86_400_000;
const retryAfter = 30 * 60_000;
const isSentence = fields<Sentence>({ text: str, at: num, model: nullable(str) });
const emptySpend = () => ({ calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });

function readOptional(path: string) {
  try { return readFileSync(path, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export function createSummaries(root: string, settings: () => Settings, options: RunnerOptions = {}) {
  const now = options.now ?? Date.now;
  const log = options.log ?? console;
  const cwd = join(root, "tmp", "summaries");
  const cachePath = join(root, "tmp", "summaries.json");
  const logPath = join(root, "tmp", "summaries-log.jsonl");
  const entries = new Map<string, { stop: number; sentence: Sentence }>();
  const inFlight = new Map<string, Promise<Sentence | undefined>>();
  const failed = new Map<string, number>();
  let loaded = false;
  let day = NaN;
  let spend = emptySpend();
  let runner: ReturnType<typeof createSummaryRunner> | undefined;
  let runnerLimits = "";

  function refreshDay() {
    const today = localDayStart(now());
    if (today === day) return;
    const totals = emptySpend();
    for (const line of readOptional(logPath).split("\n")) {
      const record = parseJson(line);
      if (!isRecord(record) || typeof record.t !== "number" || localDayStart(record.t) !== today) continue;
      totals.calls++;
      totals.inputTokens += metric(record.inputTokens) ?? 0;
      totals.outputTokens += metric(record.outputTokens) ?? 0;
      totals.costUsd += metric(record.costUsd) ?? 0;
    }
    day = today;
    spend = totals;
  }

  function load() {
    refreshDay();
    if (loaded) return;
    const cache = recordOrEmpty(parseJson(readOptional(cachePath)));
    for (const [key, sentence] of cacheEntries(cache.entries, isSentence)) {
      const split = key.lastIndexOf("@");
      const id = key.slice(0, split), stop = Number(key.slice(split + 1));
      if (split > 0 && Number.isFinite(stop) && stop > (entries.get(id)?.stop ?? -Infinity)) {
        entries.set(id, { stop, sentence });
      }
    }
    loaded = true;
  }

  function save(id: string, stop: number, sentence: Sentence) {
    if (stop < (entries.get(id)?.stop ?? -Infinity)) return;
    entries.set(id, { stop, sentence });
    for (const [id, entry] of entries) {
      if (entry.sentence.at < now() - keepFor) entries.delete(id);
    }
    const data = Object.fromEntries([...entries].map(([id, { stop, sentence }]) => [`${id}@${stop}`, sentence]));
    const temp = `${cachePath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify({ entries: data }));
      renameSync(temp, cachePath);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  async function summarize(row: Stream) {
    try {
      const cfg = settings();
      if (!cfg.command.length) return;
      load();
      const cached = entries.get(row.id);
      const stop = row.stoppedAt;
      if (stop === null || cached?.stop === stop) return cached?.sentence;
      if (cached && cached.stop > stop) return;
      const key = `${row.id}@${stop}`;
      const pending = inFlight.get(key);
      if (pending) return await pending;
      for (const [failedKey, until] of failed) {
        if (until <= now()) failed.delete(failedKey);
      }
      if (failed.has(key) || spend.calls >= cfg.dailyCap) return;
      const limits = `${cfg.timeoutSeconds}/${cfg.concurrency}`;
      if (!runner || runnerLimits !== limits) {
        runner = createSummaryRunner({ timeoutMs: cfg.timeoutSeconds * 1000, concurrency: cfg.concurrency, ...options });
        runnerLimits = limits;
      }
      const prompt = summaryPrompt(root, row);
      const call = run(runner, cfg.command, prompt, row.id, stop, key);
      inFlight.set(key, call);
      return await call.finally(() => inFlight.delete(key));
    } catch {
      log.warn("Could not read or write state sentences");
    }
  }

  async function run(runner: ReturnType<typeof createSummaryRunner>, command: string[], prompt: string, stream: string, stop: number, key: string) {
    let started: { t: number; spend: ReturnType<typeof emptySpend> } | undefined;
    let usage = noUsage;
    let sentence: Sentence | undefined;
    let failure: string | undefined;
    try {
      const result = await runner.run(command, prompt, cwd, () => {
        refreshDay();
        const cfg = settings();
        if (cfg.command.length !== command.length || cfg.command.some((arg, i) => arg !== command[i]) || spend.calls >= cfg.dailyCap) return false;
        mkdirSync(cwd, { recursive: true });
        spend.calls++;
        started = { t: now(), spend };
        return true;
      });
      if (result) {
        const { text, ...reported } = result;
        usage = reported;
        sentence = { text, at: now(), model: usage.model };
      }
    } catch (error) {
      if (!started) throw error;
      if (error instanceof OutputError) usage = error.usage;
      failure = (error instanceof Error ? error.message : String(error)).slice(0, 240);
      failed.set(key, now() + retryAfter);
    }
    if (started) {
      started.spend.inputTokens += usage.inputTokens ?? 0;
      started.spend.outputTokens += usage.outputTokens ?? 0;
      started.spend.costUsd += usage.costUsd ?? 0;
      const record = { t: started.t, stream, stop, ok: Boolean(sentence), ms: now() - started.t, ...usage, ...(failure !== undefined && { error: failure }) };
      appendFileSync(logPath, JSON.stringify(record) + "\n");
    }
    if (sentence) save(stream, stop, sentence);
    return sentence;
  }

  function status(focus: boolean) {
    const cfg = settings();
    const on = focus && !!cfg.command.length;
    try { if (cfg.command.length) refreshDay(); } catch { log.warn("Could not read state sentence spend"); }
    const totals = cfg.command.length ? spend : emptySpend();
    return { on, ...totals, cap: cfg.dailyCap, capped: on && totals.calls >= cfg.dailyCap, paused: on && (runner?.paused() ?? false) };
  }

  return { summarize, status };
}

export async function attachFocusSentences<T extends Stream>(
  rows: T[], focus: { id: string }[], summaries: ReturnType<typeof createSummaries>,
) {
  const byId = new Map(rows.map((row, index) => [row.id, index]));
  const result: (T & { sentence?: Sentence })[] = [...rows];
  const requests = focus.map(async ({ id }) => {
    const index = byId.get(id);
    if (index === undefined) return;
    const row = rows[index];
    const sentence = await summaries.summarize(row);
    if (sentence) result[index] = { ...row, sentence };
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([Promise.all(requests), new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]);
    return result.slice(); // Background completions must not change the memoized response.
  } finally {
    clearTimeout(timer);
  }
}
