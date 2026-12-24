import { expect, type Page, test } from '@playwright/test';

test('the start page and the Lab need no account and no server', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  await page.route('**/api/**', (r) => r.abort());

  await page.goto('/');
  await expect(
    page.getByText('Dhruv, what’s your update?').or(page.getByText("Dhruv, what's your update?")),
  ).toBeVisible();
  await page.getByRole('link', { name: 'See how it decides' }).click();

  await expect(page.getByText('Gets 33 of 36 conversations right')).toBeVisible();
  await page.getByRole('button', { name: /Cut off by someone else/ }).click();
  await expect(page.getByText('No mistakes.')).toBeVisible();
  await page.getByRole('button', { name: 'One-to-one bot' }).click();
  await expect(page.getByText(/does not give reasons/)).toBeVisible();
  expect(problems).toEqual([]);
});

test('joining takes a code, a link, or a code without dashes', async ({ page }) => {
  for (const typed of ['kfm-wqzt-hba', 'KFMWQZTHBA', 'https://example.com/m/kfm-wqzt-hba?x=1']) {
    await page.goto('/');
    await page.getByLabel('Meeting code or link').fill(typed);
    await page.getByRole('button', { name: 'Join' }).click();
    await expect(page).toHaveURL(/\/m\/kfm-wqzt-hba$/);
  }
  await page.goto('/');
  await page.getByLabel('Meeting code or link').fill('hello');
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByText(/isn’t a meeting code/)).toBeVisible();
});

async function signUp(page: Page, name: string, to: string) {
  await page.goto(to);
  await page.getByRole('button', { name: 'New account' }).click();
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Email').fill(`${name.toLowerCase()}-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
}

test('the assistant’s settings are kept', async ({ page }) => {
  await signUp(page, 'Ines', '/settings/assistant');
  await page.getByLabel('Name', { exact: true }).fill('R2');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Use letters only, so people can say it')).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('Iris');
  await page.getByRole('radio', { name: /Only when spoken to/ }).check();
  await page.getByLabel('Words to get right').fill('Priyanka, kubectl,\nZerodha, kubectl');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('link', { name: 'Iris' }).first()).toBeVisible();
  await expect(page.getByRole('radio', { name: /Only when spoken to/ })).toBeChecked();
  await expect(page.getByLabel('Words to get right')).toHaveValue('Priyanka, kubectl, Zerodha');
});

test('a profile, an appearance, a new password and an end', async ({ page }) => {
  await signUp(page, 'Mira', '/settings');
  await page.getByLabel('Your photo').setInputFiles({
    name: 'me.png',
    mimeType: 'image/png',
    buffer: await page.screenshot(),
  });
  await expect(page.getByRole('button', { name: 'Change photo' })).toBeVisible();
  await expect(page.locator('.photo-card img')).toHaveJSProperty('naturalWidth', 512);
  await page.getByLabel('What you do').fill('Designer');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('link', { name: 'Mira Designer' })).toBeVisible();

  await page.getByRole('link', { name: 'General' }).click();
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.getByRole('radio', { name: 'Dark' }).check({ force: true });
  expect(await background()).toBe('rgb(0, 0, 0)');
  await page.reload();
  expect(await background()).toBe('rgb(0, 0, 0)');

  await page.getByRole('link', { name: 'Sign-in and security' }).click();
  await page.getByRole('button', { name: 'Change' }).nth(1).click();
  await page.getByLabel('Current password').fill('not this one');
  await page.getByLabel('New password').fill('a brand new secret');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('That is not your password')).toBeVisible();
  await page.getByLabel('Current password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Password changed/)).toBeVisible();

  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByLabel('Password').fill('a brand new secret');
  await page.getByRole('button', { name: 'Delete account' }).click();
  await expect(page).toHaveURL('/');
  await page.goto('/settings');
  await expect(page).toHaveURL(/login/);
});

test('a voice leaves the server only after a second yes', async ({ page }) => {
  // The rest of the answer is real. Only how this server copies voices is made up.
  let maker: 'online' | null = 'online';
  await page.route('**/v1/voice', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), maker } });
  });
  await signUp(page, 'Vera', '/settings/voice');
  const begin = page.getByRole('button', { name: 'Start recording' });
  await expect(page.getByText('Your recordings go to another company, Fish Audio.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'their privacy policy' })).toHaveAttribute('href', /fish\.audio/);
  await page.getByRole('checkbox', { name: /This is my own voice/ }).check();
  await expect(begin).toBeDisabled();
  await page.getByRole('checkbox', { name: /my recordings are sent to Fish Audio/ }).check();
  await begin.click();
  await expect(page.getByRole('button', { name: 'Record this line' })).toBeVisible();

  maker = null;
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Not available here' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record this line' })).toHaveCount(0);
  // What is there can always be deleted.
  await expect(page.getByRole('button', { name: 'Delete…' })).toBeVisible();
});

test('recent meetings are in the order of the times they show', async ({ page }) => {
  await signUp(page, 'Order', '/meetings');
  await expect(page.getByText('is ready for its first meeting')).toBeVisible();
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const meeting = (title: string, over: object) => ({
    id: title,
    title,
    code: 'kfm-wqzt-hba',
    status: 'ended',
    ...over,
  });
  await page.route('**/api/v1/meetings', async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    // Only the fields that matter here; the rest is what the server gives a new meeting.
    const plain = {
      agentName: 'Nova',
      agentEnabled: true,
      mode: 'participant',
      waitingRoom: false,
      scheduledFor: null,
      endedAt: null,
    };
    await r.fulfill({
      json: {
        meetings: [
          // The order in which the server sends them: by the planned time, or when they were created.
          { ...plain, ...meeting('Held early', { scheduledFor: ago(-20), createdAt: ago(60), endedAt: ago(30) }) },
          { ...plain, ...meeting('Ended last', { createdAt: ago(40), endedAt: ago(10) }) },
          { ...plain, ...meeting('Ended first', { createdAt: ago(50), endedAt: ago(45) }) },
          { ...plain, ...meeting('Never closed', { status: 'open', createdAt: ago(300) }) },
        ],
      },
    });
  });
  await page.reload();
  await expect(page.locator('.lines .what b')).toHaveText(['Never closed', 'Ended last', 'Held early', 'Ended first']);
});

test('nothing overflows on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  for (const path of ['/', '/lab', '/login']) {
    await page.goto(path);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(360);
  }
});

test('nothing blinks on the way from one page to another', async ({ page }) => {
  await signUp(page, 'Noor', '/meetings');
  await expect(page.getByRole('button', { name: 'Start a meeting' })).toBeVisible();
  // A slow server makes any page that waits for it obvious.
  await page.route('**/api/v1/**', async (r) => {
    await new Promise((f) => setTimeout(f, 400));
    await r.continue();
  });
  await page.evaluate(() => {
    const w = window as unknown as { blinks: string[]; bar: Element | null };
    w.blinks = [];
    w.bar = document.querySelector('.bar');
    const look = () => {
      const empty = (what: string) => !document.querySelector(what)?.textContent?.trim();
      const at = location.pathname;
      if (!w.bar?.isConnected || !document.querySelector('.avatar-btn')) w.blinks.push(`${at}: the bar went away`);
      if (empty('main')) w.blinks.push(`${at}: the page was empty`);
      if (at.startsWith('/settings') && document.querySelector('.settings') && empty('.settings-title + *'))
        w.blinks.push(`${at}: the section was empty`);
      requestAnimationFrame(look);
    };
    look();
  });
  await page.getByRole('button', { name: 'Your account' }).click();
  await page.getByRole('link', { name: 'Settings' }).click();
  const list = page.getByRole('navigation', { name: 'Settings' });
  for (const section of ['General', 'Audio', 'Meetings', 'Sign-in and security', 'Keyboard shortcuts', 'Noor']) {
    await list.getByRole('link', { name: section }).click();
    await expect(list.getByRole('link', { name: section })).toHaveAttribute('aria-current', 'page');
  }
  await page.goBack();
  await expect(list.getByRole('link', { name: 'Keyboard shortcuts' })).toHaveAttribute('aria-current', 'page');
  // Out of the settings at once, not through every section again.
  await page.getByRole('link', { name: 'Back', exact: true }).click();
  await expect(page).toHaveURL(/\/meetings$/);
  await expect(page.getByRole('button', { name: 'Start a meeting' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { blinks: string[] }).blinks)).toEqual([]);
});
