// Shell commands from agent logs, made readable: one statement per line and light syntax colors.
//
// Agents write long one-liners (`cd x && for d in …; do …; done; tail …`). `shellLines` breaks one at its top-level
// `;`, `&&`, `||` and `|` (never inside quotes, `$( )` or parentheses) and indents loop and if bodies, so the result
// still runs the same. `shellHtml` colors commands, flags, strings, variables, paths and operators; a `cd` line is dimmed,
// since it only sets the folder for what follows. Commands that already span lines keep their own breaks.
import { escapeHtml } from "./markdown.ts";

const KEYWORDS = new Set(["for", "in", "do", "done", "if", "then", "elif", "else", "fi", "while", "until", "case", "esac", "function", "time"]);
const OPENS = new Set(["do", "then", "else"]);
const CLOSES = new Set(["done", "fi", "esac"]);
const RESETS = new Set([";", "&&", "||", "|", "(", "$(", "{", "\n", "&"]);

// Operators include redirections. Braces delimit groups only when they stand alone.
function operatorAt(text: string, i: number) {
  const op = /^(?:&&|\|\||;;|2>&1|&>|\d?>>|\d?>|<<<|<<|<|\||;|&|\(|\)|\{|\})/.exec(text.slice(i))?.[0];
  if (op !== "{" && op !== "}") return op;
  if (i && !/[\s;]/.test(text[i - 1])) return;
  if (/[\s;]/.test(text[i + 1] ?? " ")) return op;
}

function quoteEnd(text: string, start: number) {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length && text[i] !== quote) i += quote !== "'" && text[i] === "\\" ? 2 : 1;
  return i + 1;
}

function substitutionEnd(text: string, start: number) {
  let depth = 1;
  for (let i = start + 2; i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")" && --depth === 0) return i + 1;
  }
  return text.length;
}

// Quoted parts and command substitutions stay in their containing word.
function wordEnd(text: string, start: number) {
  let i = start;
  while (i < text.length && !/[\s;|&<>()]/.test(text[i])) {
    if (/['"`]/.test(text[i])) i = quoteEnd(text, i);
    else if (text.startsWith("$(", i)) i = substitutionEnd(text, i);
    else i += text[i] === "\\" ? 2 : 1;
  }
  return i;
}

export function lex(text: string) {
  const tokens: { kind: string; text: string }[] = [];
  let i = 0;
  const take = (kind: string, end: number) => {
    tokens.push({ kind, text: text.slice(i, end) });
    i = end;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === "\n") take("newline", i + 1);
    else if (/[ \t]/.test(c)) {
      let end = i + 1;
      while (end < text.length && /[ \t]/.test(text[end])) end++;
      take("space", end);
    } else if (c === "#" && (!tokens.length || /space|newline|op/.test(tokens[tokens.length - 1].kind))) {
      const newline = text.indexOf("\n", i);
      take("comment", newline < 0 ? text.length : newline);
    } else {
      const op = operatorAt(text, i);
      if (op) { take("op", i + op.length); continue; }
      const end = wordEnd(text, i);
      if (end === i) take("op", i + 1);
      else take(/['"`]/.test(c) ? "str" : "word", end);
    }
  }
  return tokens;
}

const BREAKS = new Set([";", "&&", "||", "|"]);

// One statement per line. Operators that join lines stay at the end of the line; `;` becomes the line break itself.
export function shellLines(text: string | null | undefined) {
  const source = String(text ?? "").trim();
  if (!source || source.includes("\n") || source.includes("<<")) return source;
  const lines: string[] = [];
  let line = "";
  let depth = 0;
  let pending = 0;
  let paren = 0;
  let first = true;
  const flush = (extra = 0) => {
    const body = line.trim();
    if (body) lines.push("  ".repeat(Math.max(0, depth + pending)) + body);
    line = "";
    pending = extra;
    first = true;
  };
  for (const token of lex(source)) {
    if (token.kind === "op" && paren === 0 && BREAKS.has(token.text)) {
      if (token.text === ";") flush(0);
      else { line = `${line.trimEnd()} ${token.text}`; flush(1); }
      continue;
    }
    if (token.kind === "op") {
      if (token.text === "(") paren++;
      if (token.text === ")") paren = Math.max(0, paren - 1);
    }
    if (token.kind === "word" && first && paren === 0) {
      if (CLOSES.has(token.text)) { depth = Math.max(0, depth - 1); pending = 0; }
      if (OPENS.has(token.text)) {
        // `do cmd` and `then cmd`: put the keyword on its own line and indent what follows.
        if (token.text === "else") depth = Math.max(0, depth - 1);
        line = token.text;
        flush(0);
        depth++;
        continue;
      }
    }
    if (token.kind !== "space") first = false;
    line += token.text;
  }
  flush();
  return lines.join("\n");
}

// The programs a command runs, in order and once each, leaving out `cd` and shell keywords: "git head tail".
// A heredoc's body is data, not commands: `cat <<'EOF'` keeps its first line and drops the body through the delimiter.
const HEREDOC = /(<<-?\s*(['"]?)([\w.-]+)\2)([^\n]*)\n[\s\S]*?\n[ \t]*\3[ \t]*(?=\n|$)/g;
export const withoutHeredocs = (text: string | null | undefined) => String(text ?? "").replace(HEREDOC, "$1$4");

export function commandNames(text: string | null | undefined) {
  const names = [];
  let start = true;
  for (const token of lex(withoutHeredocs(text))) {
    if (token.kind === "space") continue;
    if (token.kind === "op" || token.kind === "newline") { start = RESETS.has(token.text) || start; continue; }
    if (start && token.kind === "word") {
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token.text) || /^(?:do|then|else|elif|if|while|until|time|!)$/.test(token.text)) continue;
      if (!KEYWORDS.has(token.text) && token.text !== "cd" && !token.text.startsWith("[")) names.push(token.text.slice(token.text.lastIndexOf("/") + 1));
    }
    start = false;
  }
  return [...new Set(names)];
}

// Colored HTML for a command, one `<span class="sh-line">` per line.
export function shellHtml(text: string | null | undefined) {
  // Heredoc bodies stay plain text; everything else is colored line by line.
  const out: string[] = [];
  let shell: string[] = [];
  let delimiter = "";
  const flush = () => { if (shell.length) out.push(colorLines(shell.join("\n"))); shell = []; };
  for (const line of String(text ?? "").split("\n")) {
    if (delimiter) {
      out.push(`<span class="sh-line sh-heredoc">${escapeHtml(line) || " "}</span>`);
      if (line.trim() === delimiter) delimiter = "";
      continue;
    }
    shell.push(line);
    const open = /<<-?\s*(['"]?)([\w.-]+)\1/.exec(line);
    if (open) { flush(); delimiter = open[2]; }
  }
  flush();
  return out.join("");
}

function colorLines(text: string) {
  const tokens = lex(text);
  const lines: ReturnType<typeof lex>[] = [[]];
  for (const token of tokens) token.kind === "newline" ? lines.push([]) : lines[lines.length - 1].push(token);
  return lines.map((line) => {
    let command = true;
    let cd = false;
    const html = line.map((token) => {
      const value = escapeHtml(token.text);
      if (token.kind === "space") return value;
      if (token.kind === "op") { if (RESETS.has(token.text)) command = true; return `<span class="sh-op">${value}</span>`; }
      if (token.kind === "comment") return `<span class="sh-comment">${value}</span>`;
      if (token.kind === "str") { command = false; return `<span class="sh-str">${value}</span>`; }
      if (token.text === "in" && line.find((other) => other.kind === "word")?.text === "for") return `<span class="sh-kw">${value}</span>`;
      if (KEYWORDS.has(token.text) && command) { command = !["in"].includes(token.text) && token.text !== "for"; return `<span class="sh-kw">${value}</span>`; }
      if (command && /^[A-Za-z_][A-Za-z0-9_]*=/.test(token.text)) return `<span class="sh-var">${value}</span>`;
      if (command) {
        command = false;
        if (token.text === "cd" && !cd) cd = line.filter((other) => other.kind !== "space").length <= 3;
        return `<span class="sh-cmd">${value}</span>`;
      }
      if (/^-/.test(token.text)) return `<span class="sh-flag">${value}</span>`;
      if (/^\$/.test(token.text)) return `<span class="sh-var">${value}</span>`;
      if (/['"]/.test(token.text)) return value.replace(/(&#39;|&quot;|')(.*?)\1/g, '<span class="sh-str">$&</span>');
      if (/^[~./]|\//.test(token.text)) return `<span class="sh-path">${value}</span>`;
      return value;
    }).join("");
    return `<span class="sh-line${cd ? " is-cd" : ""}">${html || " "}</span>`;
  }).join("");
}
