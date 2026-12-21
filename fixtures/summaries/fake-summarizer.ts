import { readFileSync } from "node:fs";

const prompt = readFileSync(0, "utf8");
if (prompt.includes("FAIL-SUMMARY")) {
  console.error("Acme summary command failed");
  process.exit(1);
}
if (prompt.includes("SLOW-SUMMARY")) setInterval(() => {}, 60_000);
else {
  const title = /^Title: (.*)$/m.exec(prompt)?.[1] ?? "";
  const examples = [
    ["Invite expiry", "Invite expiry awaits a decision on the window before the tests can be finalized."],
    ["Webhook retries", "Webhook retries are ready for review, with replay results available to check."],
    ["Dashboard cold start", "The dashboard cold-start work is complete and the measured results are ready to share."],
    ["Invite mailer", "The invite mailer awaits review before it can merge."],
    ["Audit expiry", "The expiry audit is complete and its checks are ready to reference."],
    ["Replay queue", "The replay queue is complete and its results are ready for review."],
    ["Receipt count", "The receipt count is verified and ready to include in the rollout notes."],
  ];
  const defaults = [
    "The Acme work awaits a review of the latest changes before it moves forward.",
    "The latest Acme changes are ready to check before the next step.",
    "The Acme work has a fresh update and the next step is to review it.",
  ];
  const index = [...title].reduce((sum, char) => sum + char.codePointAt(0)!, 0) % defaults.length;
  const result = examples.find(([topic]) => title.includes(topic))?.[1] ?? defaults[index];
  console.log(JSON.stringify({
    type: "result", result, is_error: false,
    usage: { input_tokens: Math.ceil(prompt.length / 4), output_tokens: Math.ceil(result.length / 4) },
    total_cost_usd: 0.0001, modelUsage: { "fake-small": {} },
  }));
}
