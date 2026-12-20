// The note editor and the prompt builder must agree on the target of each action.
export type NoteAction = { label: string; target: "pr" | "stack"; template: string };
type ReviewAction = NoteAction | { label: string; target: "comment" };

export const reviewActions: ReadonlyMap<string, ReviewAction> = new Map<string, ReviewAction>([
  ["notes-post", { label: "Post review notes", target: "pr", template: "pr-notes-post" }],
  ["notes-work", { label: "Work through review notes", target: "pr", template: "pr-notes-work" }],
  ["stack-notes-post", { label: "Post stack notes", target: "stack", template: "stack-notes-post" }],
  ["stack-notes-work", { label: "Work through stack notes", target: "stack", template: "stack-notes-work" }],
  ["discuss-comment", { label: "Discuss comment", target: "comment" }],
]);
