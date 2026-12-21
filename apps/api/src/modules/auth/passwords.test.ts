import { describe, expect, it } from 'vitest';
import { checkPasswordRules } from './passwords.js';

const user = { email: 'jdc@example.test', name: 'Juan Dela Cruz' };
const check = (password: string) => () => checkPasswordRules(password, user);

describe('password rules', () => {
  it('refuses the name, or any part of it of four characters or more', () => {
    for (const password of [
      'juan dela cruz 2026',
      'mountain-CRUZ-river',
      'juan-likes-mangoes',
      'DelaCruz-forever-1',
    ]) {
      expect(check(password), password).toThrow('Do not use your name or email');
    }
  });

  it('accepts a long phrase without it, and ignores parts too short to mean anything', () => {
    expect(check('mountain-river-mango-42')).not.toThrow();
    expect(() =>
      checkPasswordRules('a quiet little harbour', { email: 'x@example.test', name: 'Al Li' }),
    ).not.toThrow();
  });

  it('refuses the part of the email before the @', () => {
    expect(() =>
      checkPasswordRules('harbour-mreyes-lights', { email: 'mreyes@example.test' }),
    ).toThrow('Do not use your name or email');
  });
});
