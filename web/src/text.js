export const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function clock(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Sentences about the board are written for the agent and carry element ids. People do not need the ids. */
export const withoutIds = (line) => line.replace(/ \([^(),\s]+\)/g, "");
