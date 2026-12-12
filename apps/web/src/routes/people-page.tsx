import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Columns3, Plus, Star } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/avatar';
import { PageHeader } from '@/components/page-header';
import { ColumnsDialog } from '@/components/columns-dialog';
import { CreatePersonDialog } from '@/components/person/create-person-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { duplicatesQuery, organizationsQuery, peopleQuery, tagsQuery } from '@/lib/data';
import { useVisibleColumns } from '@/lib/people-column-defs';
import { columnIncludes } from '@/lib/people-columns';
import { useSelectedSpace } from '@/lib/space-selection';
import {
  isFiltered,
  type PeopleFilters,
  type PeopleSort,
  setPeopleFilters,
  usePeopleFilters,
} from '@/lib/people-filters';
import { useSessionState } from '@/lib/session-state';
import { useKeyShortcut } from '@/lib/shortcuts';
import { cn } from '@/lib/utils';

/** On the phone, the line under the name shows the first columns. */
const PHONE_LINE_COLUMNS = 2;

export function PeoplePage(): ReactElement {
  const { t } = useTranslation();
  const { data: duplicates = [] } = useQuery(duplicatesQuery);
  // The name search lasts for this tab; filters and sort order are kept per device.
  const [q, setQ] = useSessionState<string | undefined>('people-search', undefined);
  const stored = usePeopleFilters();
  const { spaceId, spaces } = useSelectedSpace();
  const [creating, setCreating] = useState(false);
  const [choosingColumns, setChoosingColumns] = useState(false);
  const { visible: columns } = useVisibleColumns();

  const tagsQ = useQuery(tagsQuery);
  const orgsQ = useQuery(organizationsQuery({ spaceId }));
  const tags = tagsQ.data ?? [];
  const organizations = orgsQ.data ?? [];
  // A kept tag or organization that is gone (or in another space) no longer filters.
  const search: PeopleFilters = {
    ...stored,
    tag: tagsQ.isSuccess && !tags.some((tag) => tag.id === stored.tag) ? undefined : stored.tag,
    org:
      orgsQ.isSuccess && !organizations.some((org) => org.id === stored.org)
        ? undefined
        : stored.org,
  };

  const people = useQuery(
    peopleQuery({
      spaceId,
      q,
      tagId: search.tag,
      organizationId: search.org,
      favorite: search.favorite ? 'true' : undefined,
      archived: search.archived ? 'true' : undefined,
      listed: search.indirect ? 'indirect' : undefined,
      sort: search.sort,
      include: columnIncludes(columns.map((column) => column.id)),
    }),
  );
  const colorOf = (id: string) => spaces.find((s) => s.id === id)?.color ?? null;

  const setSearch = (patch: Partial<PeopleFilters>) => setPeopleFilters({ ...search, ...patch });

  useKeyShortcut(
    'n',
    useCallback(() => setCreating(true), []),
  );

  const list = people.data ?? [];

  return (
    <>
      <PageHeader
        title={t('nav.people')}
        actions={
          <div className="flex items-center gap-3">
            {duplicates.length > 0 && (
              <Link to="/duplicates" className="text-meta text-signal">
                {t('duplicates.link', { count: duplicates.length })}
              </Link>
            )}
            <span className="num text-meta text-muted-foreground" aria-live="polite">
              {t('people.count', { count: list.length })}
            </span>
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden />
              {t('people.create.button')}
              <span className="kbd border-background/40 text-background/80" aria-hidden>
                N
              </span>
            </Button>
          </div>
        }
      />

      <div className="mt-4 grid grid-cols-2 gap-2 md:flex md:flex-wrap md:items-center">
        <Input
          type="search"
          aria-label={t('people.filter.name')}
          placeholder={t('people.filter.name')}
          defaultValue={q}
          onChange={(e) => setQ(e.target.value || undefined)}
          className="col-span-2 md:w-60"
        />
        <Select
          aria-label={t('people.filter.tag')}
          value={search.tag ?? ''}
          onChange={(e) => setSearch({ tag: e.target.value || undefined })}
          className="md:w-40"
        >
          <option value="">{t('people.filter.allTags')}</option>
          {tags.map((tag) => (
            <option key={tag.id} value={tag.id}>
              #{tag.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label={t('people.filter.organization')}
          value={search.org ?? ''}
          onChange={(e) => setSearch({ org: e.target.value || undefined })}
          className="md:w-48"
        >
          <option value="">{t('people.filter.allOrganizations')}</option>
          {organizations.map((org) => (
            <option key={org.id} value={org.id}>
              {org.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label={t('people.sort.label')}
          value={search.sort ?? 'name'}
          onChange={(e) =>
            setSearch({
              sort: e.target.value === 'name' ? undefined : (e.target.value as PeopleSort),
            })
          }
          className="col-span-2 md:w-44"
        >
          <option value="name">{t('people.sort.name')}</option>
          <option value="updated">{t('people.sort.updated')}</option>
          <option value="lastContact">{t('people.sort.lastContact')}</option>
        </Select>
        {/* Own row on phones, wrapping when the labels do not fit side by side. */}
        <div className="col-span-2 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            aria-pressed={!!search.favorite}
            onClick={() => setSearch({ favorite: search.favorite ? undefined : true })}
            className={cn('flex-1', search.favorite && 'border-foreground bg-muted font-semibold')}
          >
            <Star aria-hidden className={cn(search.favorite && 'fill-current')} />
            {t('people.filter.favorites')}
          </Button>
          <Button
            variant="secondary"
            aria-pressed={!!search.indirect}
            onClick={() => setSearch({ indirect: search.indirect ? undefined : true })}
            className={cn('flex-1', search.indirect && 'border-foreground bg-muted font-semibold')}
          >
            {t('people.filter.indirect')}
          </Button>
          <Button
            variant="secondary"
            aria-pressed={!!search.archived}
            onClick={() => setSearch({ archived: search.archived ? undefined : true })}
            className={cn('flex-1', search.archived && 'border-foreground bg-muted font-semibold')}
          >
            {t('people.filter.archived')}
          </Button>
          <Button variant="secondary" onClick={() => setChoosingColumns(true)} className="flex-1">
            <Columns3 aria-hidden />
            {t('people.columns.button')}
          </Button>
        </div>
      </div>

      {people.isSuccess && list.length === 0 ? (
        <div className="mt-10 max-w-md">
          <p className="font-serif text-read">
            {q || isFiltered(search) ? t('people.emptyFiltered') : t('people.empty')}
          </p>
          {isFiltered(search) && (
            <Button
              variant="secondary"
              className="mt-3"
              onClick={() => setPeopleFilters({ sort: search.sort })}
            >
              {t('people.filter.reset')}
            </Button>
          )}
        </div>
      ) : (
        <>
          {/* Desktop: table */}
          <table className="mt-5 hidden w-full border-collapse text-left md:table">
            <thead>
              <tr className="border-b border-border-strong">
                <th className="kicker py-1.5 pr-3 font-bold whitespace-nowrap">
                  {t('people.columns.name')}
                </th>
                {columns.map((column) => (
                  <th
                    key={column.id}
                    className={cn(
                      'kicker py-1.5 pr-3 font-bold whitespace-nowrap',
                      column.numeric && 'text-right',
                    )}
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((person) => (
                <tr key={person.id} className="border-b hover:bg-muted">
                  <td className="py-2 pr-3">
                    <Link
                      to="/people/$personId"
                      params={{ personId: person.id }}
                      className="flex items-center gap-3 no-underline"
                    >
                      <Avatar
                        initials={person.initials}
                        photoUrl={person.photoUrl}
                        color={colorOf(person.spaceId)}
                      />
                      <span className="font-semibold whitespace-nowrap">
                        {person.displayName || t('people.unnamed')}
                      </span>
                      {person.favorite && (
                        <Star
                          aria-label={t('people.favorite')}
                          className="size-3.5 fill-current text-signal"
                        />
                      )}
                    </Link>
                  </td>
                  {columns.map((column) => {
                    const value = column.value(person);
                    return (
                      <td
                        key={column.id}
                        title={value ?? undefined}
                        className={cn(
                          'max-w-64 truncate py-2 pr-3',
                          column.numeric
                            ? 'num text-right text-meta text-muted-foreground'
                            : column.id === 'tags'
                              ? 'text-meta text-muted-foreground'
                              : 'text-foreground-2',
                        )}
                      >
                        {value ?? <span className="text-muted-foreground">–</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>

          {/* Mobile: list */}
          <ul className="mt-3 md:hidden">
            {list.map((person) => (
              <li key={person.id}>
                <Link
                  to="/people/$personId"
                  params={{ personId: person.id }}
                  className="flex min-h-[54px] items-center gap-3.5 border-b py-2 no-underline"
                >
                  <Avatar
                    initials={person.initials}
                    photoUrl={person.photoUrl}
                    color={colorOf(person.spaceId)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">
                      {person.displayName || t('people.unnamed')}
                      {person.favorite && (
                        <Star
                          aria-label={t('people.favorite')}
                          className="ml-1.5 inline size-3.5 fill-current text-signal"
                        />
                      )}
                    </span>
                    <span className="block truncate text-meta text-muted-foreground">
                      {columns
                        .slice(0, PHONE_LINE_COLUMNS)
                        .map((column) => column.value(person))
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}

      <CreatePersonDialog open={creating} onOpenChange={setCreating} />
      <ColumnsDialog open={choosingColumns} onOpenChange={setChoosingColumns} />
    </>
  );
}
