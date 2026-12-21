import { afterEach, describe, expect, it, vi } from 'vitest';
import { dbTarget, loadEnv } from './env.js';

loadEnv();

afterEach(() => vi.unstubAllEnvs());

describe('which database a program connects to (D-001)', () => {
  const settings = () => {
    vi.stubEnv('DB_NAME', 'main_schema');
    vi.stubEnv('DB_TEST_NAME', 'test_schema');
    vi.stubEnv('DB_USER', 'someone');
    vi.stubEnv('DB_PASSWORD', 'made-up');
  };

  it('is DB_NAME, or DB_TEST_NAME when DB_TARGET=test', () => {
    settings();
    vi.stubEnv('DB_TARGET', '');
    expect(dbTarget('app').database).toBe('main_schema');
    vi.stubEnv('DB_TARGET', 'test');
    expect(dbTarget('app').database).toBe('test_schema');
  });

  it('is the one asked for when a name is given', () => {
    settings();
    vi.stubEnv('DB_TARGET', 'test');
    expect(dbTarget('app', 'other_schema').database).toBe('other_schema');
  });
});
