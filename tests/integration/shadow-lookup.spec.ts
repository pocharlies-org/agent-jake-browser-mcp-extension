/**
 * INFRA-1751: the selector search behind browser_fill_secret (and every content action
 * that resolves a selector) must reach fields inside an OPEN shadow root — Home
 * Assistant's login puts its username input in one and document.querySelector never
 * sees it.
 *
 * The page is a synthetic fixture served over loopback (no outbound network) and the
 * function under test is the real querySelectorDeep imported from the content source,
 * evaluated inside a real Chromium DOM. Unlike extension.spec.ts this needs no
 * extension and no display: it runs headless anywhere.
 */
import { test, expect, chromium, type Browser } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isElementClickable, isElementVisible, querySelectorDeep } from '../../packages/core/src/content/selector';

const FIXTURE_HTML = `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="utf-8"><title>Shadow lookup fixture</title></head>
  <body>
    <h1>Light DOM heading</h1>
    <div id="host"></div>
    <script>
      const root = document.getElementById('host').attachShadow({ mode: 'open' });
      root.innerHTML =
        '<input name="username" type="text">' +
        '<input name="password" type="password">' +
        '<button type="button">Log in</button>';
    </script>
  </body>
</html>`;

let server: http.Server;
let origin: string;
let browser: Browser;

test.beforeAll(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(FIXTURE_HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // headless on purpose: the config's use.headless:false is for the extension suite,
  // and this one must run without a display.
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

test.afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

/** Run the real querySelectorDeep (module source injected into the page) against a selector. */
function lookup(page: import('@playwright/test').Page, selector: string): Promise<string | null> {
  return page.evaluate(
    ([src, sel]) => (0, eval)(`(${src})`)(sel)?.outerHTML ?? null,
    [querySelectorDeep.toString(), selector] as [string, string],
  );
}

test('finds an input inside an open shadow root', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/`);
    expect(await lookup(page, 'input[name=username]')).toContain('name="username"');
    expect(await lookup(page, 'button')).toContain('Log in');
  } finally {
    await page.close();
  }
});

test('light DOM keeps its current first match', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/`);
    expect(await lookup(page, 'h1')).toContain('Light DOM heading');
  } finally {
    await page.close();
  }
});

// browser_click resolves with clickable:true: elementFromPoint retargets to the shadow
// host, so without the pierce a shadow button would look covered by itself and time out.
test('a button inside the shadow root passes the clickable check', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/`);
    const clickable = await page.evaluate(
      ([visible, clickableSrc, find]) =>
        (0, eval)(`${visible}\n${clickableSrc}\n${find}\nisElementClickable(querySelectorDeep('button'))`),
      [isElementVisible.toString(), isElementClickable.toString(), querySelectorDeep.toString()],
    );
    expect(clickable).toBe(true);
  } finally {
    await page.close();
  }
});

test('a selector that matches nothing still fails to find anything', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/`);
    expect(await lookup(page, 'input[name=nonexistent]')).toBeNull();
  } finally {
    await page.close();
  }
});
