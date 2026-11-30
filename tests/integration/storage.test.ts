import { describe, expect, it } from 'vitest';

describe('jsdom test environment', () => {
  it('gives the renderer a working storage', () => {
    expect(typeof localStorage).toBe('object');
    expect(localStorage).not.toBeNull();
    localStorage.setItem('pidex.test', 'kept');
    expect(localStorage.getItem('pidex.test')).toBe('kept');
    localStorage.removeItem('pidex.test');
    expect(localStorage.getItem('pidex.test')).toBeNull();
    expect(() => localStorage.clear()).not.toThrow();
  });
});
