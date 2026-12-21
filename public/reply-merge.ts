type MergeOutcome = { dryRun?: boolean; status?: string; note?: string };
export type ReplyProgress = (message: string, accepted?: boolean) => void;

export async function replyAfterMerge(
  merge: () => Promise<MergeOutcome>, reply: () => Promise<{ dryRun?: boolean }>, progress: ReplyProgress,
) {
  progress("Reply · waiting for merge");
  try {
    const result = await merge();
    if (!result.dryRun && result.status !== "merged" && result.status !== "pending" && !(!result.status && result.note)) {
      progress("Reply not sent because the merge did not go through");
      return;
    }
  } catch {
    progress("Reply not sent because the merge did not go through");
    return;
  }
  try {
    const result = await reply();
    progress(result.dryRun ? "Reply · Dry run" : "Reply · queued in Up next", true);
  } catch (error) {
    progress("Reply · not sent: " + (error as Error).message, true);
  }
}
