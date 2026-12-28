import { expect, test } from '@playwright/test';

declare global {
  interface Window {
    __GAME_DEBUG__?: {
      ready: boolean;
      isSoftwareGl: boolean;
      getPhase: () => string;
      getTotalFrames: () => number;
      getShotsFired: () => number;
      getActiveChunks: () => number;
      getWorldOriginOffset: () => { x: number; y: number; z: number };
      getAircraft: () => {
        x: number;
        y: number;
        z: number;
        speed: number;
        pitchDeg: number;
        rollDeg: number;
        headingDeg: number;
        bombsRemaining: number;
        score: number;
        targetsDestroyed: number;
      };
      setQuality: (q: 'low' | 'medium' | 'high') => void;
      dropBomb: () => void;
    };
  }
}

test('Zero external requests, WebGL2 startup, flight maneuver, bomb drop, and pause flow', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const externalRequests: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith('http://127.0.0.1:') && !url.startsWith('http://localhost:') && !url.startsWith('data:') && !url.startsWith('blob:')) {
      externalRequests.push(url);
    }
  });

  await page.goto('/');

  await page.waitForFunction(() => window.__GAME_DEBUG__?.ready === true, null, {
    timeout: 15_000,
  });

  // Verify zero external network requests
  expect(externalRequests).toEqual([]);

  const canvas = page.locator('[data-testid="sim-canvas-host"] canvas');
  await expect(canvas).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'title');

  // Launch Sortie button
  await page.locator('[data-start="true"]').click();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'playing');

  // Wait for initial streamed chunks
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getActiveChunks() ?? 0), {
      timeout: 15_000,
    })
    .toBeGreaterThanOrEqual(9);

  const initialPos = await page.evaluate(() => window.__GAME_DEBUG__?.getAircraft());
  expect(initialPos).toBeDefined();

  // Hold Afterburner + Pitch Up briefly and verify motion & bomb release
  await page.keyboard.down('ShiftLeft');
  await page.waitForTimeout(350);
  await page.keyboard.up('ShiftLeft');

  await page.keyboard.press('Space');
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0))
    .toBeGreaterThanOrEqual(1);

  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getAircraft()?.z ?? 999), {
      timeout: 15_000,
    })
    .toBeLessThan(initialPos!.z);

  // Pause & Resume via Escape
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute('data-state', 'paused');
  await page.getByRole('button', { name: 'Resume Sortie' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'playing');

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test.describe('Mobile responsive HUD & touch controls', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('Mobile portrait HUD fit, zero overflow, >=44px touch buttons, and bomb drop', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.goto('/?autostart=1');
    await page.waitForFunction(() => window.__GAME_DEBUG__?.ready === true, null, {
      timeout: 15_000,
    });
    await expect(page.locator('body')).toHaveAttribute('data-state', 'playing');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);

    for (const label of ['Pitch Up', 'Pitch Down', 'Roll Left', 'Roll Right', 'Airbrake', 'Afterburner', 'Drop Bomb']) {
      const btn = page.getByRole('button', { name: label });
      await expect(btn).toBeVisible();
      const box = await btn.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }

    await page.getByRole('button', { name: 'Drop Bomb' }).tap();
    await expect
      .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0))
      .toBeGreaterThanOrEqual(1);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
