import { useSyncExternalStore } from 'react';

export const PEOPLE_SORTS = ['updated', 'lastContact'] as const;
export type PeopleSort = (typeof PEOPLE_SORTS)[number];

/** Filters and sort order of the people list (the name search is not kept). */
export interface PeopleFilters {
  tag?: string;
  org?: string;
  favorite?: boolean;
  archived?: boolean;
  /** Show indirect contacts instead of contacts. */
  indirect?: boolean;
  /** Undefined: by name, in the sort order of the name settings. */
  sort?: PeopleSort;
}

/** True if the list shows only part of the people (the sort order does not count). */
export const isFiltered = (f: PeopleFilters) =>
  !!(f.tag || f.org || f.favorite || f.archived || f.indirect);

// Stored per device, like the columns, the selected space and the theme. ---------------

export const FILTERS_STORAGE_KEY = 'people-filters';
const listeners = new Set<() => void>();
let current: PeopleFilters | null = null;

const id = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.length < 100 ? value : undefined;
const flag = (value: unknown) => (value === true ? true : undefined);

/** Keeps only known, well-formed values; anything else falls back to “no filter”. */
export function cleanFilters(value: unknown): PeopleFilters {
  if (!value || typeof value !== 'object') return {};
  const v = value as Record<string, unknown>;
  const filters: PeopleFilters = {
    tag: id(v.tag),
    org: id(v.org),
    favorite: flag(v.favorite),
    archived: flag(v.archived),
    indirect: flag(v.indirect),
    sort: (PEOPLE_SORTS as readonly unknown[]).includes(v.sort)
      ? (v.sort as PeopleSort)
      : undefined,
  };
  return Object.fromEntries(
    Object.entries(filters).filter(([, entry]) => entry !== undefined),
  ) as PeopleFilters;
}

function read(): PeopleFilters {
  try {
    return cleanFilters(JSON.parse(localStorage.getItem(FILTERS_STORAGE_KEY) ?? 'null'));
  } catch {
    return {};
  }
}

export function setPeopleFilters(filters: PeopleFilters) {
  current = cleanFilters(filters);
  try {
    if (Object.keys(current).length)
      localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(current));
    else localStorage.removeItem(FILTERS_STORAGE_KEY);
  } catch {
    // Not persisted (private mode); the choice lasts for this page.
  }
  listeners.forEach((notify) => notify());
}

export function usePeopleFilters(): PeopleFilters {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => (current ??= read()),
  );
}

/** For tests: forget the cached value so the next read comes from storage. */
export function resetPeopleFiltersCache() {
  current = null;
}
