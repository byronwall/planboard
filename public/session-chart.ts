import type { Session } from "../agent-session.ts";
import { escapeHtml } from "./markdown.ts";
import { agentColor, agentName, clock, exact, IDLE, messagePreview, minute, modelName, NO_COUNT, num, pct, span, type View } from "./session-format.ts";

// One bar per request in scope, in order: the prompt stacked as cache read, cache write and uncached input, the output
// below the axis on its own scale. A line traces the running total of tokens processed. Dashed rules mark compactions;
// triangles on top mark user messages, labels mark model and effort changes, and a red tick marks a failed call. An
// idle stretch longer than the prompt cache breaks the bars with a hatched gap that names its length, and clock labels
// sit on both sides of it. A picked finding lights up its requests and dims the rest.

const idleLabel = (ms: number) => ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h${Math.round(ms % 3_600_000 / 60_000) ? `${Math.round(ms % 3_600_000 / 60_000)}m` : ""}`;

function chartLayout(requests: View["requests"], width: number, height: number, wide: boolean) {
  const pad = { left: 44, right: 50, top: 16, bottom: 16 };
  const outH = wide ? 26 : 14;
  const inH = height - pad.top - pad.bottom - outH - 6;
  const base = pad.top + inH;
  // Bars sit side by side in request order; an idle stretch longer than the prompt cache opens a hatched break. Breaks
  // share at most a fifth of the plot, so a long session keeps its longest gaps as breaks and marks the rest with a tick.
  const plot = width - pad.left - pad.right;
  const idle = requests.map((request, index) => index && request.t - requests[index - 1].t > IDLE ? index : 0).filter(Boolean);
  const room = Math.floor(plot * 0.2 / 16);
  const gaps = [...idle].sort((a, b) => (requests[b].t - requests[b - 1].t) - (requests[a].t - requests[a - 1].t)).slice(0, room).sort((a, b) => a - b);
  const ticked = idle.filter((index) => !gaps.includes(index));
  const gapW = gaps.length ? Math.min(40, plot * 0.2 / gaps.length) : 0;
  const step = (plot - gaps.length * gapW) / requests.length;
  const bar = Math.max(1, Math.min(18, step - (step > 4 ? 1 : 0)));
  const slot = (index: number) => pad.left + index * step + gaps.filter((gap) => gap <= index).length * gapW;
  const maxIn = Math.max(...requests.map((request) => request.input)) || 1;
  const maxOut = Math.max(...requests.map((request) => request.output)) || 1;
  const window = Math.max(0, ...requests.map((request) => request.window || 0));
  const top = Math.max(maxIn, window && window < maxIn * 1.6 ? window : 0);
  const y = (value: number) => base - (value / top) * inH;
  const x = (index: number) => slot(index) + (step - bar) / 2;
  let running = 0;
  const cumulative = requests.map((request) => (running += request.input + request.output));
  const yc = (value: number) => base - (value / (running || 1)) * inH;
  const at = (t: number) => { const index = requests.findIndex((request) => request.t >= t); return index < 0 ? requests.length : index; };
  const ticks = [0, 0.5, 1].map((share) => share * top);
  return { width, height, pad, outH, inH, base, plot, gaps, ticked, gapW, step, bar, slot, maxOut, window, top, y, x, running, cumulative, yc, at, ticks };
}

type Layout = ReturnType<typeof chartLayout>;
type Selection = { agent: number; pick: string | null; hits: Set<number> };

function requestBars(layout: Layout, requests: View["requests"], data: Session, ui: Selection) {
  const { base, bar, height, inH, outH, maxOut, pad, slot, step, top, x } = layout;
  const { hits } = ui;
  const picked = ui.pick?.startsWith("r") ? Number(ui.pick.slice(1)) : -1;
  const failed = new Set(data.tools.filter((tool) => tool.error).map((tool) => tool.request));
  return requests.map((request, index) => {
    const fresh = request.input - request.cached - request.cacheWrite;
    const left = x(index);
    const parts: [string, number][] = [["cached", request.cached], ["write", request.cacheWrite], ["fresh", fresh]];
    let floor = base;
    const stack = parts.map(([kind, value]) => {
      if (value <= 0) return "";
      const h = (value / top) * inH;
      floor -= h;
      return `<rect class="is-${kind}" x="${left}" y="${floor}" width="${bar}" height="${Math.max(h, 0.5)}"/>`;
    }).join("");
    const out = (request.output / maxOut) * outH;
    const classes = [request.index === picked && "is-picked", ui.agent < 0 && request.agent && "is-sub", hits.has(request.index) && "is-hit"].filter(Boolean).join(" ");
    const fail = failed.has(request.index) ? `<rect class="session-fail" x="${left}" y="${base + 6 + outH + 1}" width="${Math.max(bar, 2)}" height="3"/>` : "";
    const who = ui.agent < 0 && request.agent ? `<rect class="session-who" x="${left}" y="${base + 1}" width="${bar}" height="2" style="fill:${agentColor(request.agent)}"/>` : "";
    const said = request.text ? `\n${request.text.split("\n")[0].slice(0, 120)}` : "";
    const counts = request.pending ? NO_COUNT : `Input ${exact(request.input)} (${pct(request.cached, request.input)} cache read, ${exact(request.cacheWrite)} written)\nOutput ${exact(request.output)}${request.reasoning ? ` (${exact(request.reasoning)} reasoning)` : ""}`;
    const tip = `#${index + 1} · ${clock(request.t)} · ${agentName(data, request.agent)} · ${modelName(request.model)}\n${counts}${said}`;
    return `<g class="session-bar ${classes}" data-s-pick="r${request.index}" data-tip="${escapeHtml(tip)}"><rect class="session-hit" x="${slot(index)}" y="${pad.top}" width="${Math.max(step, 1)}" height="${height - pad.top - pad.bottom}"/>${stack}${who}<rect class="is-output" x="${left}" y="${base + 6}" width="${bar}" height="${Math.max(out, 0.5)}"/>${fail}</g>`;
  }).join("");
}

function idleBreaks(layout: Layout, requests: View["requests"]) {
  const { gaps, gapW, slot, pad, inH, outH, base, ticked } = layout;
  return gaps.map((index) => {
    const left = slot(index) - gapW, idle = requests[index].t - requests[index - 1].t, next = requests[index];
    const cold = next.input && next.cached / next.input < 0.5;
    const tip = `Idle ${span(idle)}: ${clock(requests[index - 1].t)} → ${clock(next.t)}\n${cold ? `Longer than the prompt cache keeps a prompt, so the next request wrote ${exact(next.input - next.cached)} tokens again.` : "The prompt cache still held the context."}`;
    const mid = left + gapW / 2;
    return `<g class="session-break${cold ? " is-cold" : ""}" data-tip="${escapeHtml(tip)}"><rect x="${left + 2}" y="${pad.top - 2}" width="${gapW - 4}" height="${inH + outH + 10}" rx="3"/>
      <path d="M${mid - 4},${base + 6}l3,-6M${mid + 1},${base + 6}l3,-6"/>${idleLabel(idle).length * 6 + 4 <= gapW ? `<text x="${mid}" y="${pad.top + inH / 2}" text-anchor="middle">${escapeHtml(idleLabel(idle))}</text>` : ""}</g>`;
  }).join("") + ticked.map((index) => `<line class="session-idle-tick" x1="${slot(index)}" x2="${slot(index)}" y1="${base - 4}" y2="${base + 4}"/>`).join("");
}

function annotations(layout: Layout, { marks, messages }: View, data: Session) {
  const { slot, at, pad, base, inH, outH, step, bar, plot } = layout;
  const compacts = marks.filter((mark) => mark.kind === "compact").map((mark) => {
    const left = slot(at(mark.t)) - 0.5;
    const tip = `Compacted${mark.trigger ? ` (${mark.trigger})` : ""}${mark.before ? `: ${exact(mark.before)} → ${exact(mark.after || 0)} tokens` : ""} at ${clock(mark.t)}`;
    return `<g class="session-compact" data-tip="${escapeHtml(tip)}"><line x1="${left}" x2="${left}" y1="${pad.top - 4}" y2="${base + 6 + outH}"/><rect x="${left - 5}" y="${pad.top - 6}" width="10" height="${inH + outH}" fill="transparent"/></g>`;
  });
  // A model change and an effort change at the same request share one label.
  const changes = [...Map.groupBy(marks.filter((mark) => mark.kind !== "compact"), (mark) => at(mark.t))].map(([index, group]) => {
    const left = slot(index) - 0.5;
    const label = group.map((mark) => mark.kind === "model" ? modelName(mark.label) : mark.label).join(" · ");
    const tip = group.map((mark) => `${mark.kind === "model" ? "Model" : "Effort"} changed to ${mark.kind === "model" ? modelName(mark.label) : mark.label}`).join("\n") + ` at ${clock(group[0].t)}`;
    return `<g class="session-change" data-tip="${escapeHtml(tip)}"><line x1="${left}" x2="${left}" y1="${pad.top}" y2="${pad.top + 12}"/><text x="${left + 4}" y="${pad.top + 10}">${escapeHtml(label)}</text></g>`;
  });
  // Your messages are triangles, or thin ticks when there are too many to tell apart.
  const dense = messages.length * 10 > plot;
  const msgSvg = messages.map((message) => {
    const left = slot(at(message.t)) + Math.min(step, bar) / 2;
    const tip = `data-tip="${escapeHtml(`${clock(message.t)} · ${messagePreview(message.text).slice(0, 160)}`)}" data-s-pick="m${data.messages.indexOf(message)}"`;
    return dense ? `<rect class="session-msg is-tick" x="${left - 0.75}" y="${pad.top - 12}" width="1.5" height="7" ${tip}/>` : `<path class="session-msg" d="M${left - 4},${pad.top - 12}h8l-4,6z" ${tip}/>`;
  }).join("");
  return compacts.join("") + changes.join("") + msgSvg;
}

function labelPosition(layout: Layout, index: number, anchor: string, w: number) {
  const { slot, step, x, bar } = layout;
  const cx = anchor === "start" ? slot(index) : anchor === "end" ? slot(index) + step : x(index) + bar / 2;
  const [from, to] = anchor === "start" ? [cx, cx + w] : anchor === "end" ? [cx - w, cx] : [cx - w / 2, cx + w / 2];
  return { cx, from, to };
}

function clockLabels(layout: Layout, requests: View["requests"]) {
  const { gaps, slot, pad, plot, height } = layout;
  // Clock labels: the first and last request, both sides of every break, then more where they fit. A session longer
  // than a day adds the date wherever it changes from the label to the left.
  const days = requests[requests.length - 1].t - requests[0].t > 20 * 3_600_000;
  const day = (t: number) => new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });
  const wanted: [number, string][] = [[0, "start"], [requests.length - 1, "end"], ...gaps.flatMap<[number, string]>((index) => [[index, "start"], [index - 1, "end"]])];
  for (let px = days ? 200 : 170; px < plot - 80; px += days ? 200 : 170) wanted.push([Math.min(requests.length - 1, Math.round(requests.findIndex((_, index) => slot(index) - pad.left >= px))), "middle"]);
  const labels: (ReturnType<typeof labelPosition> & { index: number; anchor: string; text: string })[] = [];
  for (const [index, anchor] of wanted) {
    if (index < 0 || labels.some((label) => label.index === index)) continue;
    const text = days ? `${day(requests[index].t)} ${minute(requests[index].t)}` : minute(requests[index].t);
    const { cx, from, to } = labelPosition(layout, index, anchor, text.length * 5.6);
    if (labels.some((label) => from < label.to + 8 && to > label.from - 8)) continue;
    labels.push({ index, anchor, cx, from, to, text });
  }
  if (days) labels.sort((a, b) => a.cx - b.cx).forEach((label, position) => {
    if (position && day(requests[labels[position - 1].index].t) === day(requests[label.index].t)) label.text = minute(requests[label.index].t);
  });
  return labels.map((label) => `<text class="session-axis is-time" x="${label.cx}" y="${height - 3}" text-anchor="${label.anchor}">${escapeHtml(label.text)}</text>`).join("");
}

export function chartLayers(data: Session, view: View, selection: Selection, width: number, height: number, wide: boolean) {
  const { requests } = view;
  const layout = chartLayout(requests, width, height, wide);
  const { base, bar, cumulative, gaps, gapW, maxOut, outH, pad, running, slot, ticks, top, window, x, y, yc } = layout;
  const bars = requestBars(layout, requests, data, selection);
  const breaks = idleBreaks(layout, requests);
  const timeSvg = clockLabels(layout, requests);
  // The running total steps flat across a break, so the jump in time does not read as a jump in tokens.
  const line = cumulative.map((value, index) => `${index ? (gaps.includes(index) ? `L${(slot(index) - gapW).toFixed(1)},${yc(cumulative[index - 1]).toFixed(1)}M${slot(index).toFixed(1)},${yc(cumulative[index - 1]).toFixed(1)}L` : "L") : "M"}${(x(index) + bar / 2).toFixed(1)},${yc(value).toFixed(1)}`).join("");
  const windowLine = window && window <= top ? `<line class="session-window" x1="${pad.left}" x2="${width - pad.right}" y1="${y(window)}" y2="${y(window)}"/><text class="session-axis" x="${pad.left + 4}" y="${y(window) + 10}">context window ${num(window)}</text>` : "";
  return `
    ${ticks.map((value) => `<line class="session-grid" x1="${pad.left}" x2="${width - pad.right}" y1="${y(value)}" y2="${y(value)}"/><text class="session-axis" x="${pad.left - 6}" y="${y(value) + 3}" text-anchor="end">${num(value)}</text>`).join("")}
    <text class="session-axis" x="${pad.left - 6}" y="${base + 6 + outH / 2 + 3}" text-anchor="end">out</text>
    ${breaks}${windowLine}${bars}<path class="session-cumulative" d="${line}"/>
    <text class="session-axis is-cumulative" x="${width - pad.right + 6}" y="${yc(running) + 3}">${num(running)}</text>
    <text class="session-axis" x="${width - pad.right + 6}" y="${base + 6 + outH / 2 + 3}">${num(maxOut)}</text>
    ${timeSvg}${annotations(layout, view, data)}`;
}
