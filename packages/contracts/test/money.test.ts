import { describe, expect, it } from 'vitest';
import { formatKes, parseKesToCents } from '../src/index.js';

describe('client money helpers', () => {
  it('formats whole shillings cleanly and cents precisely', () => {
    expect(formatKes(1570000)).toMatch(/15,700/);
    expect(formatKes(1050)).toMatch(/10\.50/);
  });

  it('parses user input into integer cents and rejects nonsense', () => {
    expect(parseKesToCents('1,234.50')).toBe(123450);
    expect(parseKesToCents('KES 250')).toBe(25000);
    expect(parseKesToCents('')).toBeNull();
    expect(parseKesToCents('abc')).toBeNull();
  });
});
