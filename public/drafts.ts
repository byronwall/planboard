// Text a person typed leaves the page only after a confirmed save or an explicit discard (Cancel, Esc where the editor
// offers it, or clearing the box). Every way out asks here first: navigation, Back, a tab, an overview's ×, a redraw.
// The note popover floats over every page and keeps its own text (note-popover.ts), and the image viewer keeps an ask
// for each diagram, so neither holds the reader back.
type Notice = (message: string, error: boolean, options: { kind: "info"; description: string }) => void;
let notify: Notice = () => {};
export const setDraftNotice = (show: Notice) => { notify = show; };

export const unsent = (root: ParentNode = document) => [...root.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>("textarea, .outbound-form input")]
  .filter((field) => field.value.trim() && field.value !== field.defaultValue && (field.checkVisibility() || sending(field)) && !field.closest("#note-editor, .diagram-ask, [data-outbound-complete], [popover]:not(:popover-open), dialog:not([open])"));

// Feedback being sent is hidden behind its progress button, and comes back if the save fails.
const sending = (field: Element) => Boolean(field.closest('.outbound-form:not([hidden])')?.closest('.outbound-panel[aria-busy="true"]'));

export function keepDraft(root: ParentNode = document) {
  const field = unsent(root)[0];
  if (!field) return false;
  field.focus();
  notify("Draft kept", false, { kind: "info", description: sending(field) || field.readOnly ? "It is still being sent." : "Save it or cancel it first." });
  return true;
}
