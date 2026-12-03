export const terms = ["포커룰루", "룰루", "루루", "APL", "ㅈPL", "개츠비", "이대형"];
const hour = 3600000;
const day = 24 * hour;

// The collection day starts at 08:00 KST (23:00 UTC on the preceding date).
export function schedule(previous, now, random = Math.random) {
  const start = Math.floor((now + hour) / day) * day - hour;
  if (previous?.start === start) {
    const existing = previous.slots.filter(slot => terms.includes(slot.term));
    const added = terms.filter(term => !existing.some(slot => slot.term === term));
    if (!added.length && existing.length === previous.slots.length) return previous;
    const remaining = Math.max(0, start + 14 * hour - now);
    return { start, slots: [...existing, ...added.map(term => ({
      term, at: now + random() * remaining, done: false,
    }))].sort((a, b) => a.at - b.at) };
  }
  const order = [...terms];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const slots = order.map((term, i) => {
    const pending = previous?.slots.find(slot => slot.term === term && !slot.done);
    return { term, at: pending?.at ?? start + (i + random()) * 14 * hour / terms.length, done: false };
  });
  return { start, slots: slots.sort((a,b) => a.at - b.at) };
}
