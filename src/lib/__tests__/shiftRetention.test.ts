import { describe, it, expect } from 'vitest';
import { retentionCutoff } from '../shiftRetention';

describe('retentionCutoff', () => {
  it('is the Sunday starting last week', () => {
    expect(retentionCutoff('2026-11-15')).toBe('2026-11-08'); // Sun -> last Sunday
    expect(retentionCutoff('2026-11-18')).toBe('2026-11-08'); // Wed
    expect(retentionCutoff('2026-11-21')).toBe('2026-11-08'); // Sat
    expect(retentionCutoff('2026-11-22')).toBe('2026-11-15'); // next Sun
  });
});
