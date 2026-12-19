// The app shell supplies the live document list and navigation for Code, Issues and Slack.
export let planning = { documents: () => [], open: () => {}, peek: () => {} };
export const connectPlanning = (next) => { planning = next; };
