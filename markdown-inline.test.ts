import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { inlineMarkdown, markdownExcerpt, markdownOutline, plainInline, renderMarkdown } from "./public/markdown.ts";
import { planFocus } from "./server.ts";
import { stepTitleText } from "./public/steps-page.ts";

// Link and icon markup is noise for these cases: keep only the emphasis and code tags and the visible label.
const shape = (html: string) => html
  .replace(/<span class="sr-only">[^<]*<\/span>|<span class="external-mark"[^>]*>↗<\/span>|<svg[\s\S]*?<\/svg>/g, "")
  .replace(/<(?!\/?(?:strong|em|del|code)>)[^>]*>/g, "")
  .replace(/&#8288;/g, "");

const CASES: [string, string][] = [
  // Bold or italic wrapped around a link, with text or punctuation inside the markers.
  ["**[Read the one-pager →](https://acme.example/a).**", "<strong>Read the one-pager →.</strong>"],
  ["**Primary: [ACME-1 — Fix it](https://acme.example/ACME-1)**", "<strong>Primary: ACME-1 — Fix it</strong>"],
  ["**Change 2 — Write it in [Reference](../reference/x.md)**", "<strong>Change 2 — Write it in Reference</strong>"],
  ["**[a](https://acme.example/a)** and **[b](https://acme.example/b)**", "<strong>a</strong> and <strong>b</strong>"],
  ["**[a](https://acme.example/a) and [b](https://acme.example/b)**", "<strong>a and b</strong>"],
  ["*[a](https://acme.example/a)*", "<em>a</em>"],
  ["_Note: see [x](https://acme.example/x)._", "<em>Note: see x.</em>"],
  ["~~[old](https://acme.example/o)~~ replaced", "<del>old</del> replaced"],
  ["[**bold label**](https://acme.example/b)", "<strong>bold label</strong>"],
  // Emphasis around code spans; markers inside code stay literal and never pair with prose.
  ["**bold `code` bold**", "<strong>bold <code>code</code> bold</strong>"],
  ["`a*b` and *c*", "<code>a*b</code> and <em>c</em>"],
  ["**unclosed and `**` code", "**unclosed and <code>**</code> code"],
  // Nesting and runs.
  ["a **b *c* d** e", "a <strong>b <em>c</em> d</strong> e"],
  ["*a **b** c*", "<em>a <strong>b</strong> c</em>"],
  ["***both***", "<strong><em>both</em></strong>"],
  ["**Form = Orbit's *safe*** `x`**:** y", "<strong>Form = Orbit's <em>safe</em></strong> <code>x</code><strong>:</strong> y"],
  ["**a**b**c**", "<strong>a</strong>b<strong>c</strong>"],
  ["~~gone~~ kept", "<del>gone</del> kept"],
  // Literal asterisks and underscores stay as written.
  ["2 * 3 * 4", "2 * 3 * 4"],
  ["int > 2**127", "int &gt; 2**127"],
  ["** spaced **", "** spaced **"],
  ["****", "****"],
  ["\\*literal\\* and \\_x\\_", "*literal* and _x_"],
  ["snake_case_name and __init__.py and APP__PUBLIC_URL", "snake_case_name and __init__.py and APP__PUBLIC_URL"],
  ["_em here_, not_this_one", "<em>em here</em>, not_this_one"],
];

test("inline emphasis closes around links, code and punctuation, and literal markers stay text", () => {
  for (const [source, expected] of CASES) assert.equal(shape(inlineMarkdown(source, "tasks/TASK-0001/TASK-0001.md")), expected, source);
});

test("emphasis never reaches into link attributes or tooltips", () => {
  const html = inlineMarkdown("*see [a label long enough to clip *here*](https://acme.example/a_b_c) now*", "reference/x.md");
  assert.match(html, /href="https:\/\/acme\.example\/a_b_c"/);
  assert.doesNotMatch(html, /href="[^"]*<|data-tip="[^"]*</);
  assert.equal(shape(html), "<em>see a label long enough to clip <em>here</em> now</em>");
});

test("emphasis spans list items, headings, tables and block quotes", () => {
  const html = renderMarkdown([
    "## **[Plan](https://acme.example/p)** now",
    "",
    "- **Primary: [ACME-1](https://acme.example/1)**",
    "",
    "| A | B |",
    "| - | - |",
    "| **[x](https://acme.example/x).** | ~~y~~ |",
    "",
    "> _quoted [z](https://acme.example/z)_",
  ].join("\n"), "reference/x.md");
  const wrapped = renderMarkdown("2. **`a` → b;\n   [c](https://acme.example/c).**\n   - child\n- [ ] _open\n  task_", "reference/x.md");
  assert.match(wrapped, /^<ol start="2"><li><strong><code>a<\/code> → b;\n<a [^>]*>c[\s\S]*?<\/a>&#8288;\.<\/strong><ul><li>child<\/li><\/ul><\/li><\/ol>/);
  assert.match(wrapped, /<input class="task-box" type="checkbox"  tabindex="-1" aria-hidden="true"><em>open\ntask<\/em>/);
  assert.doesNotMatch(html.replace(/<code>[\s\S]*?<\/code>/g, "").replace(/<[^>]*>/g, ""), /\*\*|~~|(^|\W)_\w/);
});

// Plain-text labels (the day rail, outlines, excerpts, step titles) drop the same markers the renderer draws, and only those.
test("plain-text labels lose emphasis markers but keep literal asterisks and underscores", () => {
  const source = "**Primary.** Review [the stack](https://acme.example/s) and `a*b`, _soon_, ~~not~~ my_var __init__ 2**127 \\*lit\\*";
  assert.equal(plainInline(source), "Primary. Review the stack and a*b, soon, not my_var __init__ 2**127 *lit*");
  assert.equal(plainInline(source, { code: true }), "Primary. Review the stack and `a*b`, soon, not my_var __init__ 2**127 *lit*");
  assert.deepEqual(planFocus("- TASK-0001 — **Primary.** Review [the stack](https://acme.example/s).\n## **Ship** my_func"), { tasks: [{ id: "TASK-0001", note: "Primary. Review the stack." }], headings: ["Ship my_func"] });
  assert.equal(markdownOutline("## **[Plan](x.md)** for my_func", 1)[0].title, "Plan for my_func");
  assert.equal(markdownExcerpt("- **Bold [x](y.md)** with snake_case\n> _quoted_"), "Bold x with snake_case quoted");
  assert.equal(plainInline("[`a*b` **x**](y.md) and `[c](d)`"), "a*b x and [c](d)");
  assert.equal(stepTitleText("**Ship** `a*b` [notes](tasks/TASK-0001/notes.md) — why"), "Ship `a*b` notes");
});

// Every Markdown file the repository ships (the demo workspace and the test fixtures) renders without a stray marker.
test("no emphasis markers leak from the example workspace or the fixtures", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".md")) files.push(path);
    }
  };
  walk("examples/workspace");
  walk("fixtures");
  const leaks: string[] = [];
  for (const file of files) {
    const html = renderMarkdown(readFileSync(file, "utf8"), relative("examples/workspace", file));
    const text = html.replace(/<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>/g, "").replace(/<[^>]*>/g, "\n");
    for (const line of text.split("\n")) if (/\*\*\S|\S\*\*|~~|(^|[^\w_])_[^\s_][^_]*[^\s_]_(?![\w_])/.test(line)) leaks.push(`${file}: ${line.trim()}`);
  }
  assert.deepEqual(leaks, []);
});

// The image viewer builds one set from embedded images and image links, joined by path, so both carry it.
test("image links in a table cell and embedded images carry the path the image viewer joins on", () => {
  const html = renderMarkdown("| Tried | Evidence |\n| --- | --- |\n| Flights | [fl-01](fl-01.png), [log](run.log) |\n\n![Shot](fl-01.png)\n", "tasks/TASK-0001/TASK-0001.md");
  assert.match(html, /<a class="markdown-asset-link" href="[^"]*fl-01\.png[^"]*" data-image-link="tasks\/TASK-0001\/fl-01\.png"/);
  assert.match(html, /<button class="markdown-image-trigger"[^>]* data-image-path="tasks\/TASK-0001\/fl-01\.png"/);
  assert.doesNotMatch(html, /data-image-link="[^"]*run\.log"/);
});
