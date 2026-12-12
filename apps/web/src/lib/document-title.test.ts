import { describe, expect, it } from 'vitest';
import { documentTitle } from './document-title';

describe('document title', () => {
  it('puts the page before the app name', () => {
    expect(documentTitle('Jana Berger')).toBe('Jana Berger · Rekindly');
    expect(documentTitle('  ')).toBe('Rekindly');
    expect(documentTitle(null)).toBe('Rekindly');
  });
});
