import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { BRANDS, GLYPHS, brandMark, glyph } from "./public/icons.js";
import { iconHash } from "./scripts/icons.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const manifest: Parameters<typeof iconHash>[0] & { hash: string } = JSON.parse(read("./scripts/icons.json"));

test("generated icons match the pinned manifest and generator offline", () => {
  assert.equal(iconHash(manifest, read("./public/icons.js")), manifest.hash, "Run npm run icons");
  assert.deepEqual([...Object.keys(GLYPHS), ...Object.keys(BRANDS)].sort(), Object.keys(manifest.icons).sort());
  for (const [key, { set }] of Object.entries(manifest.icons)) {
    const mark = set === "lucide-static" ? glyph(key) : brandMark(key);
    assert.doesNotMatch(mark, /undefined|<script|\shref=/, key);
    assert.match(mark, set === "lucide-static" ? /stroke="currentColor"/ : /<g fill="currentColor" stroke="none">/, key);
  }
});

test("Open on GitHub uses a filled GitHub mark even inside a stroked button", () => {
  assert.match(read("./public/needs-you.ts"), /brandMark\("github"\)\}Open on GitHub/);
  assert.ok(brandMark("github").includes(`<g fill="currentColor" stroke="none">${BRANDS.github}</g>`));
});

// Allow individual drawings, never a whole module. Consume each exception at most once.
const drawings: Record<string, string[]> = {
  "actions.ts": ['<svg width="${width}" height="${height}" aria-hidden="true"><defs><marker id="${marker}"'],
  "diff-map.ts": ['<svg class="code-map-ribbons" width="${width}"', '<svg xmlns="http://www.w3.org/2000/svg" width="${width + 24}" height="${height + top + 24}"'],
  "dock.ts": ['<svg class="dock-ring" viewBox="0 0 16 16"'],
  "needs-you.ts": ['<svg class="nv-edge${from > to ? " is-up" : ""}" data-from="${from}" data-to="${to}"'],
  "session.ts": ['<svg width="${width}" height="${height}" role="img" aria-label="Tokens per request"'],
};

test("only data drawings may emit SVG outside icons.js", () => {
  for (const file of readdirSync(new URL("./public/", import.meta.url))) {
    if (file === "icons.js" || !/\.(ts|js|html|css)$/.test(file)) continue;
    let source = read("./public/" + file);
    for (const prefix of drawings[file] || []) source = source.replace(prefix, "");
    assert.ok(!/(?:<|%3c)svg\b/i.test(source), `${file}: use glyph() or brandMark() or identify a new data drawing`);
    for (const [, name] of source.matchAll(/(?:\b(?:glyph|drawGlyph|g)\(|data-glyph=)["']([\w-]+)["']/g)) {
      assert.ok(Object.hasOwn(GLYPHS, name), `${file}: unknown glyph ${name}`);
    }
    for (const [, name] of source.matchAll(/\bbrandMark\(["']([\w-]+)["']/g)) {
      assert.ok(Object.hasOwn(BRANDS, name), `${file}: unknown brand ${name}`);
    }
  }
});
