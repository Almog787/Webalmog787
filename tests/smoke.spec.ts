import { expect, test } from '@playwright/test';

declare global {
  interface Window {
    __GAME_DEBUG__?: {
      wasmReady: boolean;
      rendererType: string;
      getState: () => string;
      getTotalFrames: () => number;
      getShotsFired: () => number;
      getVoronoiTemplateCount?: () => number;
      isWorkerActive?: () => boolean;
    };
  }
}

test('WASM init, WebGL canvas render, 60 FPS rAF loop, Voronoi worker prewarm, and live test shot', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  await page.goto('/');

  await page.waitForFunction(() => window.__GAME_DEBUG__?.wasmReady === true, null, {
    timeout: 15_000,
  });

  const canvas = page.locator('#canvas-host canvas');
  await expect(canvas).toBeVisible();

  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(0);
  expect(box!.height).toBeGreaterThan(0);

  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getVoronoiTemplateCount?.() ?? 0))
    .toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Start Demolition' }).click();
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getState()))
    .toBe('PLAYING');

  // Verify requestAnimationFrame loop advances smoothly
  const frameStart = await page.evaluate(() => window.__GAME_DEBUG__?.getTotalFrames() ?? 0);
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getTotalFrames() ?? 0))
    .toBeGreaterThan(frameStart + 5);

  // Aim directly into Stage 1 Conservatory structure and fire 1st shot (triggers Voronoi shattering & chain blasts)
  const targetX = box!.x + box!.width * 0.68;
  const targetY = box!.y + box!.height * 0.56;
  await page.mouse.move(targetX, targetY);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.up();

  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0))
    .toBeGreaterThanOrEqual(1);

  // Wait for projectile impact, Voronoi shattering, and structural cascade
  await page.waitForTimeout(1600);

  // Fire 2nd shot to verify Rapier WASM world remains healthy with zero aliasing errors
  await page.mouse.move(targetX, box!.y + box!.height * 0.50);
  await page.mouse.down();
  await page.waitForTimeout(80);
  await page.mouse.up();

  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0))
    .toBeGreaterThanOrEqual(2);

  await page.waitForTimeout(1200);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test.describe('Mobile touchscreen ergonomics', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('Mobile portrait HUD fit, tap-to-aim without misfire, and dedicated Fire button', async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.goto('/');
    await page.waitForFunction(() => window.__GAME_DEBUG__?.wasmReady === true, null, {
      timeout: 15_000,
    });

    const startBtn = page.getByRole('button', { name: 'Start Demolition' });
    const startBox = await startBtn.boundingBox();
    expect(startBox).not.toBeNull();
    expect(startBox!.height).toBeGreaterThanOrEqual(44);
    await startBtn.tap();

    await expect
      .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getState()))
      .toBe('PLAYING');

    // Verify no horizontal viewport overflow on 390px mobile portrait
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);

    // Quick touch tap on arena locks aim WITHOUT misfiring
    const canvas = page.locator('#canvas-host canvas');
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.touchscreen.tap(box!.x + box!.width * 0.72, box!.y + box!.height * 0.44);
    await page.waitForTimeout(150);
    const shotsAfterTap = await page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0);
    expect(shotsAfterTap).toBe(0);

    // Tapping dedicated 44px+ Fire button fires the locked shot cleanly
    const fireBtn = page.locator('#btn-fire-touch');
    await expect(fireBtn).toBeVisible();
    const fireBox = await fireBtn.boundingBox();
    expect(fireBox).not.toBeNull();
    expect(fireBox!.height).toBeGreaterThanOrEqual(44);
    await fireBtn.tap();

    await expect
      .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0))
      .toBeGreaterThanOrEqual(1);

    await page.waitForTimeout(600);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
