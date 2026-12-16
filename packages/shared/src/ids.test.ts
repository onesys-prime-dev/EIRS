import { describe, expect, it } from 'vitest';
import { uuidv7, UUID_RE } from './ids.js';

describe('uuidv7', () => {
  it('is a version 7 UUID with the RFC variant', () => {
    const id = uuidv7();
    expect(id).toMatch(UUID_RE);
    expect(id[14]).toBe('7');
    expect('89ab').toContain(id[19]);
  });

  it('sorts by time', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a < b).toBe(true);
  });
});
