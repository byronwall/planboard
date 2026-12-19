// Node cannot load a .ts entry point from node_modules. Ship a plain launcher for the installed package.
import { readFile, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

const source = await readFile(new URL("../bin.ts", import.meta.url), "utf8");
await writeFile(new URL("../bin.js", import.meta.url), stripTypeScriptTypes(source), { mode: 0o755 });
