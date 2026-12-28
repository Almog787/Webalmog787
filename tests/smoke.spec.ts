import { expect, test } from '@playwright/test';

declare global {
  interface Window {
    __GAME_DEBUG__?: {
      wasmReady: boolean;
      mode?: string;
      rendererType: string;
      getState: () => string;
      getSeed?: () => number;
      getCityName?: () => string;
      getMoodId?: () => string;
      getCityBlockCount?: () => number;
      regenerateWorld?: (seed?: number) => void;
      getTotalFrames: () => number;
      getShotsFired: () => number;
      getCameraMode?: () => string;
      getDestructionPct?: () => number;
      getAircraftPos?: () => {
        x: number;
        y: number;
        z: number;
        yaw: number;
        pitch: number;
        roll: number;
        speed: number;
        crashed: boolean;
        inCloud: boolean;
      };
    };
  }
}

test('3D procedural city world init, flight, bombing, camera switch, and New World regeneration', async ({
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

  await page.goto('/');

  await page.waitForFunction(() => window.__GAME_DEBUG__?.wasmReady === true, null, {
    timeout: 15_000,
  });

  const info = await page.evaluate(() => ({
    mode: window.__GAME_DEBUG__?.mode,
    seed: window.__GAME_DEBUG__?.getSeed?.(),
    blocks: window.__GAME_DEBUG__?.getCityBlockCount?.() ?? 0,
  }));
  expect(info.mode).toBe('3D');
  expect(info.blocks).toBeGreaterThanOrEqual(40);

  const canvas = page.locator('#canvas-host canvas');
  await expect(canvas).toBeVisible();

  await page.getByRole('button', { name: 'Start 3D Flight' }).click();
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getState()))
    .toBe('PLAYING');

  const pos0 = await page.evaluate(() => window.__GAME_DEBUG__?.getAircraftPos?.());
  expect(pos0).toBeDefined();
  expect(pos0!.crashed).toBe(false);

  // Verify idle aircraft advances forward along -Z safely (poll for software WebGL pacing)
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getAircraftPos?.()?.z ?? 999), {
      timeout: 12_000,
    })
    .toBeLessThan(pos0!.z - 10);

  // Fire heavy bomb & cycle camera view
  await page.keyboard.press('Space');
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0))
    .toBeGreaterThanOrEqual(1);

  await page.keyboard.press('c');
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getCameraMode?.()))
    .toBe('wing');

  // Verify New World button regenerates a brand-new unique seed & city while flying
  await page.locator('#btn-new-world').click();
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getSeed?.()))
    .not.toBe(info.seed);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test.describe('Mobile 3D touchscreen ergonomics', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('Mobile portrait HUD fit, zero overflow, >=44px flight buttons, and tap Fire', async ({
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

    await page.goto('/');
    await page.waitForFunction(() => window.__GAME_DEBUG__?.wasmReady === true, null, {
      timeout: 15_000,
    });

    await page.getByRole('button', { name: 'Start 3D Flight' }).tap();
    await expect
      .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getState()))
      .toBe('PLAYING');

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);

    for (const sel of ['#btn-new-world', '#btn-turn-left', '#btn-pitch-up', '#btn-pitch-down', '#btn-turn-right', '#btn-boost', '#btn-fire-touch']) {
      const btn = page.locator(sel);
      await expect(btn).toBeVisible();
      const b = await btn.boundingBox();
      expect(b).not.toBeNull();
      expect(b!.height).toBeGreaterThanOrEqual(44);
    }

    // Quick touch tap on sky does not misfire
    const canvas = page.locator('#canvas-host canvas');
    const box = await canvas.boundingBox();
    await page.touchscreen.tap(box!.x + box!.width * 0.5, box!.y + box!.height * 0.4);
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0)).toBe(0);

    // Tap Fire button to drop bomb
    await page.locator('#btn-fire-touch').tap();
    await expect
      .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0))
      .toBeGreaterThanOrEqual(1);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
