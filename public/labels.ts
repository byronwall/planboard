export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export const cleanChatTitle = (title: string) => title.replace(/^[^\p{L}\p{N}#]+/u, "").replace(/^[a-z]+\s·\s/, "").trim() || title;

export const normalName = (name = "") => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[._-]+/g, " ").replace(/\s+/g, " ").trim();

export function githubAppSlug(login: string) {
  const name = login.toLowerCase();
  if (name.startsWith("app/") || name.endsWith("[bot]")) return name.replace(/^app\//, "").replace(/\[bot\]$/, "");
}
