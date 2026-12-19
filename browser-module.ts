import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

// Node imports TypeScript directly. The local server and recorded demo serve the same JavaScript URLs.
export async function browserModule(path: string) {
  const source = stripTypeScriptTypes(await readFile(path, "utf8"));
  return source.replace(/^(\s*(?:import|export)\s+(?:[^;"']*?\s+from\s+)?["']\.\/[^"']+)\.ts(["'])/gm, "$1.js$2");
}
