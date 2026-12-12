import { expect, type APIRequestContext, test } from '@playwright/test';

test.use({ viewport: { width: 1280, height: 900 } });

async function api<T = { id: string }>(
  request: APIRequestContext,
  method: string,
  path: string,
  data?: unknown,
) {
  const res = await request.fetch(path, { method, data });
  expect(res.ok(), `${method} ${path}: ${await res.text()}`).toBe(true);
  return (res.status() === 204 ? null : await res.json()) as T;
}

async function person(request: APIRequestContext, firstName: string, lastName: string) {
  const { spaces } = await api<{ spaces: { id: string }[] }>(request, 'GET', '/api/v1/spaces');
  return api(request, 'POST', '/api/v1/people', { spaceId: spaces[0]!.id, firstName, lastName });
}

test('a deleted person comes back with “Undo” and opens again', async ({ page, request }) => {
  const rita = await person(request, 'Rita', 'Rückgabe');
  await page.goto(`/people/${rita.id}`);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL('/people');

  const notice = page.getByRole('status').filter({ hasText: 'moved to the trash' });
  await expect(notice).toContainText('“Rita Rückgabe” moved to the trash.');
  await notice.getByRole('button', { name: 'Undo' }).click();

  await expect(page).toHaveURL(`/people/${rita.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Rita Rückgabe' })).toBeVisible();
  await expect(page).toHaveTitle('Rita Rückgabe · Rekindly');
  await expect(notice).toHaveCount(0);
  await page.goto('/trash');
  await expect(page.getByText('Rita Rückgabe')).toHaveCount(0);
});

test('⌘Z / Ctrl+Z undoes the last deletion, the notice goes away by itself', async ({
  page,
  request,
}) => {
  const ben = await person(request, 'Ben', 'Okafor');
  await api(request, 'POST', `/api/v1/people/${ben.id}/facts`, { text: 'Drinks no coffee' });
  await page.goto(`/people/${ben.id}`);
  const facts = page.getByRole('region', { name: 'Facts', exact: true });

  await facts.getByRole('button', { name: 'Remove Drinks no coffee' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(facts).not.toContainText('Drinks no coffee');
  const notice = page.getByRole('status').filter({ hasText: 'moved to the trash' });
  await expect(notice).toContainText('“Drinks no coffee” moved to the trash.');

  await page.keyboard.press('ControlOrMeta+z');
  await expect(facts).toContainText('Drinks no coffee');
  await expect(notice).toHaveCount(0);

  // Without undo, the notice disappears after a few seconds.
  await facts.getByRole('button', { name: 'Remove Drinks no coffee' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(notice).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(notice).toHaveCount(0, { timeout: 10_000 });
  await expect(facts).not.toContainText('Drinks no coffee');
});

test('the people list keeps sort order and filters on this device, not the name search', async ({
  page,
  context,
  request,
}) => {
  await person(request, 'Filter', 'Probe');
  // A tag nobody has, so the filtered list is empty whatever other tests created.
  await api(request, 'POST', '/api/v1/tags', { name: 'nobody-yet' });
  await page.goto('/people');
  await page.getByRole('combobox', { name: 'Sort' }).selectOption('lastContact');
  await page.getByRole('combobox', { name: 'Tag' }).selectOption({ label: '#nobody-yet' });
  await page.getByRole('button', { name: 'Favourites' }).click();
  await page.getByRole('searchbox', { name: 'Filter by name' }).fill('Probe');
  await expect(page.getByText('Nobody matches these filters.')).toBeVisible();

  // A new tab (or the next visit) starts with the same list.
  const later = await context.newPage();
  await later.goto('/people');
  await expect(later.getByRole('combobox', { name: 'Sort' })).toHaveValue('lastContact');
  await expect(later.getByRole('button', { name: 'Favourites' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(later.getByRole('combobox', { name: 'Tag' })).toHaveValue(/.+/);
  await expect(later.getByRole('searchbox', { name: 'Filter by name' })).toHaveValue('');

  // When nothing matches, one click shows everyone again; the sort order stays.
  await later.getByRole('button', { name: 'Show everyone' }).click();
  await expect(later.getByRole('button', { name: 'Favourites' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(later.getByRole('combobox', { name: 'Tag' })).toHaveValue('');
  await expect(later.getByRole('combobox', { name: 'Sort' })).toHaveValue('lastContact');
});
