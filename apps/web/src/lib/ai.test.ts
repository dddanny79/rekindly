import { describe, expect, it } from 'vitest';
import type { Entry } from '@app/shared';
import { canSuggestFacts } from './ai';

const person = (spaceId: string) => ({
  id: `p-${spaceId}`,
  displayName: 'X',
  initials: 'X',
  spaceId,
  photoUrl: null,
});
const note = (spaceId: string, peopleSpaces: string[], extra: Partial<Entry> = {}): Entry => ({
  id: 'e1',
  spaceId,
  kind: 'note',
  direction: null,
  occurredAt: '2026-01-01T00:00:00.000Z',
  title: null,
  bodyMd: 'text',
  organization: null,
  people: peopleSpaces.map(person),
  source: 'user',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});
const released = (id: string) => id === 'a' || id === 'b';

describe('suggest facts button', () => {
  it('shows only when the note and all its people are in released spaces', () => {
    expect(canSuggestFacts(note('a', ['a']), released)).toBe(true);
    expect(canSuggestFacts(note('a', ['a', 'b']), released)).toBe(true);
    // A person of a space that is not released makes the whole note private.
    expect(canSuggestFacts(note('a', ['a', 'x']), released)).toBe(false);
    // The note's own space counts, not only that of its people.
    expect(canSuggestFacts(note('x', ['a']), released)).toBe(false);
    expect(canSuggestFacts(note('a', []), released)).toBe(false);
    expect(canSuggestFacts(note('a', ['a'], { source: 'sync' }), released)).toBe(false);
  });
});
