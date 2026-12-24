import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, type BrowserContextOptions, chromium, expect, type Page, test } from '@playwright/test';

/**
 * People in separate browsers on a real LiveKit call, with cameras. One "microphone" plays a recorded
 * question. Only the AI services behind the agent are scripted.
 */
const QUESTION = path.join(import.meta.dirname, '../../agent/test/fixtures/ask-nova-mic.wav');
const open: Browser[] = [];
const crashes: string[] = [];
test.afterEach(async () => {
  for (const b of open.splice(0)) await b.close();
  expect(crashes.splice(0)).toEqual([]);
});

async function person(
  baseURL: string | undefined,
  microphone?: string,
  options: BrowserContextOptions = {},
  repeat = false,
): Promise<Page> {
  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      ...(microphone ? [`--use-file-for-fake-audio-capture=${microphone}${repeat ? '' : '%noloop'}`] : []),
    ],
  });
  open.push(browser);
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 }, ...options });
  const page = await context.newPage();
  page.on('pageerror', (e) => crashes.push(e.message));
  return page;
}

async function signUp(page: Page, name: string) {
  await page.goto('/meetings');
  await expect(page).toHaveURL(/login\?next=/);
  await page.getByRole('button', { name: 'New account' }).click();
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Email').fill(`${name.toLowerCase()}-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('button', { name: 'Start a meeting' })).toBeVisible();
}

async function arrive(page: Page, link: string, name: string, speaking = false) {
  await page.goto(link);
  await page.getByLabel('Your name').fill(name);
  // A fake microphone beeps, so only the person with the question keeps theirs on.
  if (!speaking) await page.getByRole('button', { name: 'Turn microphone off' }).click();
}

const tile = (page: Page, name: string) => page.getByRole('article', { name, exact: true });
const captions = (page: Page) => page.locator('.captions');

test('a planned meeting, from the waiting room to the notes', async ({ baseURL }) => {
  test.setTimeout(120_000);
  const host = await person(baseURL);
  await signUp(host, 'Dhruv');
  await host.getByRole('button', { name: 'Plan a meeting' }).click();
  await host.getByLabel('Title').fill('Friday sync');
  await host.getByRole('switch', { name: 'Waiting room' }).check();
  await host.getByRole('button', { name: 'Create meeting' }).click();
  await expect(host.getByRole('heading', { name: 'Friday sync' })).toBeVisible();
  const meetingUrl = host.url();
  await host.getByRole('link', { name: 'Join', exact: true }).click();
  await expect(host).toHaveURL(/\/m\//);
  const link = host.url();
  await host.getByRole('button', { name: 'Turn microphone off' }).click();
  await host.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(tile(host, 'Nova, AI')).toBeVisible();

  const arjun = await person(baseURL);
  await arrive(arjun, link, 'Arjun');
  await expect(arjun.getByText(/Nova is an AI/)).toBeVisible();
  await arjun.getByRole('button', { name: 'Ask to join' }).click();
  await expect(arjun.getByText('Waiting for Dhruv to let you in')).toBeVisible();
  await host.getByRole('button', { name: 'Let in' }).click();
  await expect(tile(arjun, 'Dhruv').locator('video')).toBeVisible();

  // Typed, so nobody is interrupted. Everyone sees the answer.
  await arjun.keyboard.press('t');
  await arjun.getByLabel('Message everyone').fill('@Nova when is the demo?');
  await arjun.keyboard.press('Enter');
  await expect(arjun.locator('.bubble.nova').getByText('The demo is on Friday at four.')).toBeVisible();
  await arjun.keyboard.press('Escape');

  const priya = await person(baseURL, QUESTION);
  await arrive(priya, link, 'Priya', true);
  await priya.getByRole('button', { name: 'Ask to join' }).click();
  await host.getByRole('button', { name: 'Let in' }).click();
  for (const page of [host, arjun, priya]) {
    await expect(captions(page).getByText('Nova, when is the demo?').first()).toBeVisible({ timeout: 20_000 });
    await expect(captions(page).getByText('The demo is on Friday at four.').first()).toBeVisible();
  }

  await host.locator('.foot-panels').getByRole('button', { name: 'Nova' }).click();
  await expect(host.getByText(/Last answer began \d\.\d s after/)).toBeVisible();
  await expect(host.getByText('Called Nova by name').first()).toBeVisible();
  await expect(host.getByRole('heading', { name: 'Listening' })).toBeVisible();
  await host.getByRole('button', { name: 'Catch me up' }).click();
  await expect(host.getByText('only to you')).toBeVisible();

  // The host may mute people, but not listen in by unmuting them.
  await host.getByRole('button', { name: 'People' }).first().click();
  await host.getByRole('button', { name: 'Mute Priya' }).click();
  await expect(priya.getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
  await expect(arjun.getByRole('button', { name: 'Remove from meeting' })).toHaveCount(0);

  await arjun.keyboard.press('h');
  await expect(tile(host, 'Arjun').getByLabel('Hand raised')).toBeVisible();
  await arjun.getByRole('button', { name: 'React', exact: true }).click();
  await arjun.getByRole('button', { name: 'React with 🎉' }).click();
  await expect(host.locator('.reactions').getByText('🎉')).toBeAttached();

  await tile(host, 'Arjun').hover();
  await tile(host, 'Arjun').getByRole('button', { name: 'Options for Arjun' }).click();
  await host.getByRole('button', { name: 'Remove from meeting' }).click();
  await host.getByRole('dialog', { name: 'Remove Arjun?' }).getByRole('button', { name: 'Remove' }).click();
  await expect(arjun.getByText('The host removed you from the meeting')).toBeVisible();

  await host.getByRole('button', { name: 'Leave' }).click();
  await host.getByRole('button', { name: 'End for everyone' }).click();
  await host.getByRole('button', { name: 'End meeting' }).click();
  await expect(priya.getByText('The host ended the meeting')).toBeVisible();

  await host.goto(meetingUrl);
  await expect(host.getByText('Who is presenting the demo?')).toBeVisible({ timeout: 15_000 });
  await expect(host.locator('.talk').getByText('The demo is on Friday at four.').first()).toBeVisible();
  await expect(host.locator('.talk').getByText('(in the chat)').first()).toBeVisible();

  const save = host.getByRole('dialog', { name: 'Download' });
  for (const [type, name] of [
    ['PDF', 'Friday sync.pdf'],
    ['Word', 'Friday sync.docx'],
  ] as const) {
    await host.getByRole('button', { name: 'Meeting options' }).click();
    await host.getByRole('button', { name: 'Download' }).click();
    await save.getByRole('radio', { name: type }).check({ force: true });
    const file = host.waitForEvent('download');
    await save.getByRole('button', { name: 'Download' }).click();
    expect((await file).suggestedFilename()).toBe(name);
    await expect(save).toBeHidden();
  }

  await host.getByRole('button', { name: 'Meeting options' }).click();
  await host.getByRole('button', { name: 'Delete' }).click();
  await host.getByRole('dialog', { name: 'Delete “Friday sync”?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(host).toHaveURL(/\/meetings$/);
  await expect(host.getByText('Friday sync')).toHaveCount(0);
});

test('a stand-in goes to the meeting without its owner', async ({ baseURL }) => {
  const owner = await person(baseURL);
  await signUp(owner, 'Kabir');
  await owner.getByRole('button', { name: 'Plan a meeting' }).click();
  await owner.getByLabel('Title').fill('Standup');
  await owner.getByRole('button', { name: 'Stands in for me' }).click();
  await owner.getByLabel('Your update').fill('Search is merged.');
  await owner.getByRole('button', { name: 'Create meeting' }).click();
  const code = await owner.locator('.link-text').textContent();
  await owner.close();

  const phone = await person(baseURL, undefined, {
    viewport: { width: 390, height: 800 },
    hasTouch: true,
    isMobile: true,
  });
  await arrive(phone, `/m/${code?.split('/').at(-1)}`, 'Meera');
  await expect(phone.getByText('Nova is an AI standing in for Kabir.')).toBeVisible();
  await phone.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(tile(phone, 'Nova, AI')).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await phone.getByRole('button', { name: 'Leave' }).click();
  await phone.getByRole('button', { name: 'Join again' }).click();
  await phone.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(tile(phone, 'Nova, AI')).toBeVisible();
});

test('starts in one click, and shares a screen', async ({ baseURL }) => {
  const host = await person(baseURL);
  await signUp(host, 'Sana');
  await host.getByRole('button', { name: 'Start a meeting' }).click();
  await expect(host).toHaveURL(/\/m\//);
  await host.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(tile(host, 'Sana').locator('video')).toBeVisible();
  const guest = await person(baseURL);
  await arrive(guest, host.url(), 'Tom');
  await guest.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(tile(host, 'Tom')).toBeVisible();
  await guest.getByRole('button', { name: 'Share screen' }).click();
  await expect(guest.getByText('You’re sharing your screen')).toBeVisible();
  await expect(tile(host, 'Tom’s screen').locator('video')).toBeVisible({ timeout: 20_000 });
  await guest.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(tile(host, 'Tom’s screen')).toHaveCount(0);
});

/** Takes the camera away as a browser does when its camera process breaks down, for this many attempts to open it. */
const loseCamera = (page: Page, attempts: number) =>
  page.evaluate((attempts) => {
    const w = window as unknown as { cameras: MediaStreamTrack[]; refuse: number };
    w.refuse = attempts;
    const camera = w.cameras.at(-1);
    camera?.stop();
    camera?.dispatchEvent(new Event('ended'));
  }, attempts);

test('a camera that breaks down comes back, or says why not', async ({ baseURL }) => {
  test.setTimeout(120_000);
  const page = await person(baseURL);
  await page.addInitScript(() => {
    const w = window as unknown as { cameras: MediaStreamTrack[]; refuse: number };
    w.cameras = [];
    w.refuse = 0;
    const devices = navigator.mediaDevices;
    const open = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (wanted) => {
      if (wanted?.video && w.refuse-- > 0) throw new DOMException('Requested device not found', 'NotFoundError');
      const stream = await open(wanted);
      w.cameras.push(...stream.getVideoTracks());
      return stream;
    };
  });
  await signUp(page, 'Mira');
  await page.getByRole('button', { name: 'Start a meeting' }).click();
  await expect(page).toHaveURL(/\/m\//);
  await expect(page.locator('video')).toBeVisible({ timeout: 30_000 });
  // Joining closes the camera and opens it again, and not every browser is ready for that at once.
  await page.evaluate(() => {
    (window as unknown as { refuse: number }).refuse = 2;
  });
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  const video = tile(page, 'Mira').locator('video');
  await expect(video).toBeVisible({ timeout: 30_000 });

  // LiveKit tries once by itself, at once. That is too early for a browser that is still starting its camera again.
  await loseCamera(page, 2);
  await expect(video).toHaveCount(0);
  await expect(video).toBeVisible({ timeout: 25_000 });
  await expect(page.getByText('Your camera stopped for a moment. It is back.')).toBeVisible();

  await loseCamera(page, 1000);
  await expect(page.getByText('Your camera stopped. Trying to open it again.')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Your camera stopped and could not be opened again.')).toBeVisible({ timeout: 25_000 });
  await expect(video).toHaveCount(0);
  // Plugged in again: the button works.
  await page.evaluate(() => {
    (window as unknown as { refuse: number }).refuse = 0;
  });
  await page.getByRole('button', { name: 'Turn camera on' }).click();
  await expect(video).toBeVisible();
});

/** How much greener than red the middle of a picture is. The fake camera shows a bright green room. */
const greenness = (page: Page, name: string) =>
  tile(page, name)
    .locator('video')
    .evaluate((v: HTMLVideoElement) => {
      if (!v.videoWidth) return null;
      const c = new OffscreenCanvas(16, 16);
      const g = c.getContext('2d') as OffscreenCanvasRenderingContext2D;
      g.drawImage(v, 0, 0, 16, 16);
      const d = g.getImageData(0, 0, 16, 16).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += (d[i + 1] as number) - (d[i] as number);
      return sum / (d.length / 4);
    });

test('a hidden room is never shown, not even for a moment', async ({ baseURL }) => {
  test.setTimeout(120_000);
  const host = await person(baseURL);
  await signUp(host, 'Lena');
  await host.getByRole('button', { name: 'Start a meeting' }).click();
  await expect(host).toHaveURL(/\/m\//);
  await host.getByRole('button', { name: 'Turn camera off' }).click();
  await host.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(tile(host, 'Lena')).toBeVisible();

  const guest = await person(baseURL);
  // Small, because test machines draw effects without a graphics card.
  await guest.addInitScript(() => {
    if (!localStorage.getItem('interject:settings'))
      localStorage.setItem('interject:settings', JSON.stringify({ quality: 'low' }));
  });
  await arrive(guest, host.url(), 'Omar');
  await guest.getByRole('button', { name: 'Backgrounds and effects' }).click();
  await guest.getByRole('button', { name: 'Studio' }).click();
  await guest.getByRole('button', { name: 'Back to joining' }).click();
  await expect(guest.getByText('Lena is here.')).toBeVisible();
  await guest.getByRole('button', { name: 'Join', exact: true }).click();

  const watch = async () => {
    await expect(tile(host, 'Omar').locator('video')).toBeVisible({ timeout: 30_000 });
    const seen: number[] = [];
    for (let i = 0; i < 40; i++) {
      const g = await greenness(host, 'Omar').catch(() => null);
      if (g !== null) seen.push(g);
      await host.waitForTimeout(60);
    }
    expect(seen.length).toBeGreaterThan(5);
    expect(Math.max(...seen)).toBeLessThan(20);
  };
  await watch();
  // Off and on again opens the camera anew, which is where a gap could be.
  await guest.keyboard.press('v');
  await expect(tile(host, 'Omar').locator('video')).toHaveCount(0);
  await guest.keyboard.press('v');
  await watch();
  // Without the background the green room is there, so the test above does look at the right thing.
  await guest.keyboard.press('e');
  await guest.getByRole('button', { name: 'Remove all effects' }).click();
  await expect.poll(() => greenness(host, 'Omar'), { timeout: 20_000 }).toBeGreaterThan(60);
});

test('Nova learns a voice, speaks with it, and forgets it', async ({ baseURL }) => {
  test.setTimeout(120_000);
  // Only the two seconds of the recording in which somebody speaks, again and again.
  const whole = readFileSync(QUESTION);
  const spoken = whole.subarray(44 + 32_000 * 6, 44 + 32_000 * 8);
  const head = Buffer.from(whole.subarray(0, 44));
  head.writeUInt32LE(36 + spoken.length, 4);
  head.writeUInt32LE(spoken.length, 40);
  const microphone = test.info().outputPath('voice.wav');
  mkdirSync(path.dirname(microphone), { recursive: true });
  writeFileSync(microphone, Buffer.concat([head, spoken]));
  const page = await person(baseURL, microphone, {}, true);
  await signUp(page, 'Tara');
  await page.goto('/settings/voice');
  const begin = page.getByRole('button', { name: 'Start recording' });
  await expect(begin).toBeDisabled();
  await page.getByRole('checkbox', { name: /This is my own voice/ }).check();
  await begin.click();
  for (const line of [1, 2, 3]) {
    await page.getByRole('button', { name: `Line ${line}`, exact: true }).click();
    await page.getByRole('button', { name: 'Record this line' }).click();
    // Not before the microphone has really started, for which the recorder allows six seconds.
    await expect(page.getByRole('button', { name: 'Done' })).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(3000);
    // It may have stopped by itself already.
    await page
      .getByRole('button', { name: 'Done' })
      .click({ timeout: 1000 })
      .catch(() => {});
    await expect(page.getByRole('button', { name: `Line ${line}, recorded` })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Make my voice' }).click();
  await expect(page.getByRole('img', { name: /Match: \d+ percent/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Hear Nova as you' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  const learning = page.getByRole('switch', { name: 'Keep improving from my meetings' });
  await expect(learning).not.toBeChecked();
  await learning.check();
  await page.reload();
  await expect(learning).toBeChecked();

  await page.getByRole('button', { name: 'Delete…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(begin).toBeVisible();
});

test('a wrong link says so', async ({ page }) => {
  await page.goto('/m/abc-defg-hjk');
  await expect(page.getByRole('heading', { name: 'Can’t open this meeting' })).toBeVisible();
});
