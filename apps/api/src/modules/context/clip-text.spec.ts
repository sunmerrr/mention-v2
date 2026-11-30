import { clipText } from '@app/shared/monitoring/domain/clip-text';
import { describe, expect, it } from 'vitest';

describe('clipText', () => {
  it('never leaves half an emoji that PostgreSQL json rejects', () => {
    const text = `${'가'.repeat(139)}𝗥𝗔𝗡𝗞`;
    const clipped = clipText(text, 140);
    expect(clipped).toBe('가'.repeat(139));
    expect(clipped.isWellFormed()).toBe(true);
    expect(clipText('abc😀', 5)).toBe('abc😀');
    expect(clipText('short', 140)).toBe('short');
  });
});
