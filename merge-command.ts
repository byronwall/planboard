import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MergeRow } from "./streams.ts";

async function mergeOutput(root: string, [file, ...args]: string[], payload: object) {
  // A regular stdin fd also works with deadline wrappers that discard socket stdin.
  const scratch = await mkdtemp(join(tmpdir(), "planboard-merge-"));
  try {
    const path = join(scratch, "request.json");
    await writeFile(path, JSON.stringify(payload) + "\n", { mode: 0o600 });
    const input = await open(path, "r");
    try {
      const child = spawn(file, args, { cwd: root, stdio: [input.fd, "pipe", "ignore"], timeout: 255_000, killSignal: "SIGKILL" });
      const chunks: Buffer[] = [];
      let bytes = 0;
      // A failed spawn can leave stdout unset. once(child, "close") also rejects on "error".
      child.stdout?.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 256_000) child.kill("SIGKILL");
        else chunks.push(chunk);
      });
      const [code, signal] = await once(child, "close");
      if (bytes > 256_000) throw new Error("The merge command exceeded its output limit. Check GitHub before clicking again.");
      if (signal || code === 124) throw new Error("The merge command stopped before reporting a result. Check GitHub before clicking again.");
      if (code !== 0) throw new Error(`The merge command exited with code ${code}. Check GitHub before clicking again.`);
      return Buffer.concat(chunks).toString("utf8");
    } finally {
      await input.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function runMergeCommand(root: string, command: string[], row: MergeRow, layers: MergeRow["layers"], whole: boolean) {
  const payload = {
    version: 1, repo: row.slug, base: row.base, whole,
    layers: layers.map(({ number, head, branch, base, tasks }) => ({ number, head, branch, base, tasks: [...new Set(tasks)] })),
  };
  let stdout: string;
  try {
    stdout = await mergeOutput(root, command, payload);
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    if (failure.code === "ENOENT" || failure.code === "EACCES") throw new Error(`Could not start the configured merge command (${failure.code}).`);
    throw error;
  }
  const invalid = "The merge command returned an invalid result. Check GitHub before clicking again.";
  let result: { status?: unknown; message?: unknown; merged?: unknown; note?: unknown } | null;
  try { result = JSON.parse(stdout); } catch { throw new Error(invalid); }
  if (!result) throw new Error(invalid);
  const { status, message, merged, note } = result;
  if ((status !== "merged" && status !== "pending" && status !== "blocked" && status !== "partial") ||
      typeof message !== "string" || !message.trim() || !Array.isArray(merged) ||
      (status === "merged" && merged.length !== layers.length) ||
      (status === "blocked" && merged.length)) throw new Error(invalid);
  const verified = merged.map((pr: unknown, i) => {
    if (!pr || typeof pr !== "object" || !("number" in pr) || typeof pr.number !== "number" || pr.number !== layers[i]?.number ||
        !("sha" in pr) || typeof pr.sha !== "string" || !/^[a-f0-9]{40}$/i.test(pr.sha) ||
        !("url" in pr) || typeof pr.url !== "string") throw new Error(invalid);
    return { number: pr.number, sha: pr.sha, url: pr.url };
  });
  return { status, message: message.trim(), merged: verified, note };
}
