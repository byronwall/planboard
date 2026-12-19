// The app shell supplies the live document list and navigation for Code, Issues and Slack.
import type { DocumentSummary } from "../server.ts";

type Planning = {
  documents: () => DocumentSummary[];
  open: (path: string, anchor?: string) => void;
  peek: (path: string) => void;
};
export let planning: Planning = { documents: () => [], open: () => {}, peek: () => {} };
export const connectPlanning = (next: Planning) => { planning = next; };
