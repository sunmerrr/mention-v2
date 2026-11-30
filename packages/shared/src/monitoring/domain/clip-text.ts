/**
 * Shortens text to at most `max` UTF-16 units without splitting an emoji or other astral
 * character. A cut half (a lone surrogate) is rejected by PostgreSQL json and jsonb.
 */
export function clipText(text: string, max: number) {
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/u.test(cut) ? cut.slice(0, -1) : cut;
}
