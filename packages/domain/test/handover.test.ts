import { describe, expect, it } from 'vitest';
import {
  HANDOVER_MAX_ATTEMPTS,
  assertHandoverOpen,
  displayHandoverCode,
  generateHandoverCode,
  isValidHandoverFormat,
  normalizeHandoverCode,
} from '../src/handover.js';

describe('handover codes', () => {
  it('normalises case, spaces and dashes', () => {
    expect(normalizeHandoverCode(' k7-4q ')).toBe('K74Q');
    expect(normalizeHandoverCode('NND LNG')).toBe('NNDLNG');
  });

  it('generates unambiguous codes of a fixed length', () => {
    const code = generateHandoverCode((max) => Math.floor(max / 2));
    expect(code).toHaveLength(6);
    expect(code).not.toMatch(/[01OIL]/);
    expect(isValidHandoverFormat(code)).toBe(true);
  });

  it('formats for display', () => {
    expect(displayHandoverCode('NNDLNG')).toBe('NND-LNG');
  });

  it('locks after the allowed number of attempts', () => {
    expect(() => assertHandoverOpen(HANDOVER_MAX_ATTEMPTS - 1)).not.toThrow();
    expect(() => assertHandoverOpen(HANDOVER_MAX_ATTEMPTS)).toThrowError(/Too many incorrect/);
  });
});
