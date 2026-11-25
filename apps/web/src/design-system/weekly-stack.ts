/** Stack order from the axis up: the two stances first so their counts read against zero. */
export const weeklyStack = [
  { key: 'negative', tone: 'negative', label: '부정' },
  { key: 'positive', tone: 'positive', label: '긍정' },
  { key: 'other', tone: 'neutral', label: '중립·혼합' },
  { key: 'unreviewed', tone: 'unreviewed', label: '미분류' },
] as const;
