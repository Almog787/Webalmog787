import { expect, test } from '@playwright/test';
import type {} from '../src/engine/types';

test('Zero external requests, WebGL2 & Rapier3D startup, rocket blast destruction, C4/Grapple tools, Rebuild, and Pause', async ({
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
    if (
      !url.startsWith('http://127.0.0.1:') &&
      !url.startsWith('http://localhost:') &&
      !url.startsWith('data:') &&
      !url.startsWith('blob:')
    ) {
      externalRequests.push(url);
    }
  });

  await page.goto('/');

  await page.waitForFunction(() => window.__GAME_DEBUG__?.ready === true, null, {
    timeout: 15_000,
  });

  expect(externalRequests).toEqual([]);

  const canvas = page.locator('[data-testid="sim-canvas-host"] canvas');
  await expect(canvas).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'title');

  // Switch map on title screen then start
  await page.getByRole('button', { name: /Downtown Core/i }).click();
  await page.locator('[data-start="true"]').click();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'playing');

  // Fire rocket straight at central skyscraper and verify displaced blocks rise
  await page.evaluate(() => window.__GAME_DEBUG__?.firePrimary());
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0))
    .toBeGreaterThanOrEqual(1);

  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getSnapshot()?.displacedBlocks ?? 0), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0);

  // Switch to C4, plant charge, detonate via F
  await page.keyboard.press('Digit2');
  await expect.poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getTool())).toBe('c4');
  await page.evaluate(() => window.__GAME_DEBUG__?.firePrimary());
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getSnapshot()?.c4Placed ?? 0))
    .toBeGreaterThanOrEqual(1);
  await page.keyboard.press('KeyF');
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getSnapshot()?.c4Placed ?? 99))
    .toBe(0);

  // Switch to Grapple and attach tether
  await page.keyboard.press('Digit3');
  await page.evaluate(() => window.__GAME_DEBUG__?.firePrimary());
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getSnapshot()?.grappleActive ?? false))
    .toBe(true);

  // Rebuild City [R] resets destruction back to 0%
  await page.getByRole('button', { name: 'Rebuild City' }).click();
  await expect
    .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getSnapshot()?.displacedBlocks ?? 999))
    .toBe(0);

  // Pause & Resume via Escape
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute('data-state', 'paused');
  await page.getByRole('button', { name: 'Resume Demolition' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-state', 'playing');

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test.describe('Mobile responsive HUD & touch controls', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('Mobile portrait HUD fit, zero overflow, >=44px touch buttons, and tool firing', async ({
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

    for (const label of ['Move Forward', 'Move Back', 'Move Left', 'Move Right', 'Fire Tool']) {
      const btn = page.getByRole('button', { name: label });
      await expect(btn).toBeVisible();
      const box = await btn.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }

    await page.getByRole('button', { name: 'Fire Tool' }).tap();
    await expect
      .poll(async () => page.evaluate(() => window.__GAME_DEBUG__?.getShotsFired() ?? 0))
      .toBeGreaterThanOrEqual(1);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
