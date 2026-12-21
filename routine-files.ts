import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const viewer = fileURLToPath(new URL(".", import.meta.url));
const entry = join(viewer, "cli.ts");
export const CLI = viewer.includes("/node_modules/") ? "npx planboard"
  : "node " + (/^[\w./-]+$/.test(entry) ? entry : "'" + entry.replaceAll("'", "'\\''") + "'");

// Only server-built paths. Walk one level at a time so mkdir cannot follow a workspace symlink.
export async function localPath(root: string, path: string, parents = false, directory = false) {
  let file = root;
  const parts = path.split("/");
  for (const [i, part] of parts.entries()) {
    if (!part || part === "." || part === ".." || part.includes("\\")) throw new Error("Invalid record path.");
    file = join(file, part);
    if (parents && i < parts.length - 1) {
      await mkdir(file).catch(e => { if (e.code !== "EEXIST") throw e; });
    }
    const info = await lstat(file).catch(e => { if (e.code !== "ENOENT") throw e; });
    if (info && !(!directory && i === parts.length - 1 ? info.isFile() : info.isDirectory())) throw new Error(`Unsafe path: ${path}`);
  }
  return file;
}

export async function readLocal(root: string, path: string) {
  return readFile(await localPath(root, path), "utf8").catch(e => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
}

// Publish complete files without replacing a competing writer's result or exposing partial Markdown.
export async function createOnce(root: string, path: string, body: string) {
  const file = await localPath(root, path, true);
  const tmp = file + "." + randomUUID() + ".tmp";
  await writeFile(tmp, body, { flag: "wx" });
  try {
    await link(tmp, file);
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return false;
  } finally {
    await unlink(tmp);
  }
}
