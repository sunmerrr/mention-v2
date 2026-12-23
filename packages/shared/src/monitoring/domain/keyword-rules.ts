/** Unicode and alias boundaries shared by Node collection and validation. */
export const keywordIdentity = (value: string) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s._-]+/gu, '');
const normalized = (value: string) =>
  value.normalize('NFKC').toLowerCase().replace(/ß/gu, 'ss').replace(/ς/gu, 'σ');
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const cache = new Map<string, RegExp>();
function expression(keyword: string, numeric: boolean) {
  const key = `${numeric ? 1 : 0}${keyword}`,
    existing = cache.get(key);
  if (existing) return existing;
  const compact = normalized(keyword).replace(/[\s._-]+/gu, '');
  let pattern = '(?!)';
  if (compact) {
    if (numeric && compact.includes('[숫자]'))
      pattern = compact
        .split('[숫자]')
        .map((part) => [...part].map(escaped).join('[\\s._-]*'))
        .join('[\\s._-]*[0-9]+[\\s._-]*');
    else if (/^[가-힣]$/u.test(compact))
      pattern = `(?<![가-힣a-z0-9])${escaped(compact)}(?:(?:님|씨)(?:이랑|하고|한테|에게|께서|은|는|이|가|을|를|도|의|랑)?|이랑|하고|한테|에게|께서|은|는|이|가|을|를|도|의|랑)?(?![가-힣a-z0-9])`;
    else {
      pattern = [...compact].map(escaped).join('[\\s._-]*');
      if (/^[a-z0-9]+$/u.test(compact)) pattern = `(?<![a-z0-9])${pattern}(?![a-z0-9])`;
    }
  }
  const compiled = new RegExp(pattern, 'u');
  cache.set(key, compiled);
  // Above the number of exclusion phrases in use: a smaller cap recompiled every phrase per text.
  if (cache.size > 4096) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return compiled;
}
/** Blanks each phrase out of an already normalized text, keeping offsets and word boundaries. */
function masked(value: string, phrases: readonly string[]) {
  return phrases.reduce(
    (current, phrase) =>
      current.replace(new RegExp(expression(phrase, false).source, 'gu'), (hit) =>
        '#'.repeat(hit.length),
      ),
    value,
  );
}
/** Keywords found in the text; `ignore` phrases (homonyms such as "위대한 개츠비") never match. */
export function keywordMatches(
  text: string,
  keywords: readonly string[],
  numeric = false,
  ignore: readonly string[] = [],
) {
  const value = masked(normalized(text), ignore);
  return keywords.filter((word) => expression(word, numeric).test(value));
}

export function keywordSpans(text: string, keywords: readonly string[]) {
  const value = normalized(text);
  return keywords.flatMap((keyword) =>
    [...value.matchAll(new RegExp(expression(keyword, false).source, 'gu'))].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
    })),
  );
}
