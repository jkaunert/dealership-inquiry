import { chromium, webkit } from 'playwright';

const [url, browserName = 'chrome', mode = 'headed'] = process.argv.slice(2);
const browsers = { chrome: chromium, chromium, webkit };

if (!url || !browsers[browserName] || !['headed', 'headless'].includes(mode)) {
  console.error('Usage: node diagnose.mjs <full-url> [chrome|chromium|webkit] [headed|headless]');
  process.exit(2);
}

const target = new URL(url);
if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
  console.error('Provide an HTTP(S) URL without embedded credentials');
  process.exit(2);
}

let browser;
try {
  browser = await browsers[browserName].launch({
    ...(browserName === 'chrome' && { channel: 'chrome' }),
    headless: mode === 'headless',
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  const response = await page.goto(target.href, {
    waitUntil: 'domcontentloaded',
    timeout: 20000,
  });
  const headers = response?.headers() ?? {};
  const finalUrl = new URL(page.url());

  console.log(JSON.stringify({
    browser: browserName,
    mode,
    status: response?.status(),
    sameUrl: finalUrl.href === target.href,
    finalPage: finalUrl.origin + finalUrl.pathname,
    server: headers.server,
    viaCloudFront: headers.via?.toLowerCase().includes('cloudfront') ?? false,
    challengeHeader: headers['cf-mitigated'] === 'challenge',
  }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
} finally {
  await browser?.close();
}
