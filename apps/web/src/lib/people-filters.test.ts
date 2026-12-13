import { beforeEach, describe, expect, it } from 'vitest';
import {
  cleanFilters,
  FILTERS_STORAGE_KEY,
  isFiltered,
  resetPeopleFiltersCache,
  setPeopleFilters,
} from './people-filters';

describe('people filters', () => {
  beforeEach(() => {
    localStorage.clear();
    resetPeopleFiltersCache();
  });

  it('keeps only known, well-formed values', () => {
    expect(
      cleanFilters({
        tag: 't1',
        org: '',
        favorite: true,
        archived: 'yes',
        indirect: false,
        sort: 'lastContact',
        q: 'Jana',
      }),
    ).toEqual({ tag: 't1', favorite: true, sort: 'lastContact' });
    expect(cleanFilters({ sort: 'shoeSize' })).toEqual({});
    expect(cleanFilters('broken')).toEqual({});
    expect(cleanFilters(null)).toEqual({});
  });

  it('stores the choice per device and removes it when nothing is set', () => {
    setPeopleFilters({ indirect: true, sort: 'updated' });
    expect(JSON.parse(localStorage.getItem(FILTERS_STORAGE_KEY)!)).toEqual({
      indirect: true,
      sort: 'updated',
    });
    setPeopleFilters({});
    expect(localStorage.getItem(FILTERS_STORAGE_KEY)).toBeNull();
  });

  it('counts filters, not the sort order', () => {
    expect(isFiltered({ sort: 'updated' })).toBe(false);
    expect(isFiltered({ archived: true })).toBe(true);
  });
});
