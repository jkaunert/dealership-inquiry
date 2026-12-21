import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';

const inventoryWords = /\b(?:shop|browse|view|search|see|all|our)?\s*new\s+(?:vehicle|car|truck|inventory|model|[a-z]+ inventory)/i;
const badInventoryWords = /\b(used|pre[- ]?owned|certified|offer|special|research|lease|order|comparison|arrival)\b/i;
const inventoryPath = /\/(?:new[-_]?(?:inventory|vehicles?|cars?|trucks?|search)|inventory\/new|searchnew|new)(?:[/.?_-]|$)|[?&](?:type|condition)=new\b/i;
const vehiclePath = /\/(?:vehicle[-_]?details?|vehicle\/[a-hj-npr-z0-9]{17}|detail|(?:view)?vdp|new[-_][^/?]{10,}|inventory\/new[-_/][^/?]{8,}|new\/[a-z]{3,}\/[^/?]{8,}|inventory\/[^/?]*[a-hj-npr-z0-9]{17})(?:[/.?_-]|$)|[?&]vin=[a-hj-npr-z0-9]{17}\b/i;
const newInventoryDirectory = /\/inventory\/new[-_/]vehicles?(?:[/?]|$)/i;
const vehicleTitle = /\b20[2-3]\d\s+[a-z]/i;
const inquiryPriority = [
  /request (?:more )?(?:info(?:rmation)?|details)|more (?:info(?:rmation)?|details)|ask (?:us |a )?question/i,
  /(?:contact|email|message|inquire)(?: us| dealer| seller| about this vehicle)?|check availability|is this (?:car|vehicle) available/i,
  /get (?:e[- ]?price|(?:(?:a|your|my|today['’]s) )?(?:quote|price|best price|internet price))|request (?:a )?quote|unlock (?:today['’]s )?(?:price|offer)|confirm availability/i,
];
const excludedControl = /phone|call|text|chat|trade|newsletter|appointment|finance|payment|credit|test drive|apply|privacy|directions|service|mailto:|tel:/i;
const submitWords = /submit|send(?: message| inquiry| request)?|request (?:info(?:rmation)?|quote|price)|check availability|contact (?:us|dealer)|get (?:my |your |a )?(?:price|quote)|confirm availability|inquire/i;
const receiptWords = /(?:thank you|thanks) for (?:contacting|your (?:interest|inquiry|request|message|submission)|reaching out|submitting)|we(?:['’]ve| have) received your (?:inquiry|request|message|submission|information)|your (?:inquiry|request|message|submission|information) (?:has been |was |is )?(?:received|sent|(?:successfully )?submitted)|(?:message|inquiry|request) sent successfully|successfully (?:sent|submitted) your (?:inquiry|request|message)|submission successful/i;
const confirmationFollowup = /(?:we(?:'ll| will)|(?:someone|a member|our team|a representative)[^.!?]{0,35} will) (?:be in touch|contact you|reach out|get back to you|respond)/i;
const verificationWords = /verify (?:that )?you (?:are|['’]re) (?:a )?human|(?:verifying|checking) your browser/i;
const blockWords = /access (?:denied|to this page has been denied)|request (?:was )?blocked|just a moment|attention required|security check|too many requests|unusual traffic/i;

class Blocked extends Error {
  constructor(message, details = {}) {
    super(message);
    this.details = details;
  }
}

function safeUrl(value) {
  try {
    const { origin, pathname } = new URL(value);
    return origin + pathname;
  } catch {
    return '';
  }
}

async function bodyText(frame, timeout = 700) {
  return frame.locator('body').innerText({ timeout }).catch(() => '');
}

async function blockedBy(page, frame = page.mainFrame()) {
  const title = await frame.title().catch(() => '');
  const body = await bodyText(frame);
  const message = title + '\n' + body.slice(0, 1200);
  if (verificationWords.test(message)) return 'The site displayed a verification challenge';
  for (const iframe of await frame.locator('iframe[title*="challenge" i], iframe[src*="/bframe"], iframe[title*="captcha" i]:not([title="reCAPTCHA"])').all()) {
    if (await iframe.isVisible().catch(() => false)) return 'The site displayed a verification challenge';
  }
  return blockWords.test(message) ? 'The site displayed an access restriction' : '';
}

async function inquiryBlock(page, form) {
  const mainBlock = await blockedBy(page);
  if (mainBlock || form.frame === page.mainFrame()) return mainBlock;
  return blockedBy(page, form.frame);
}

async function go(page, url) {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 18_000 });
  if (response && [401, 403, 407, 429, 451, 503].includes(response.status())) {
    const challengeHeader = response.headers()['cf-mitigated'] === 'challenge';
    const blockEvidence = challengeHeader
      ? 'The response identified a verification challenge'
      : await blockedBy(page);
    throw new Blocked('Navigation returned HTTP ' + response.status(), {
      requestedUrl: safeUrl(url),
      responseUrl: safeUrl(response.url()),
      httpStatus: response.status(),
      ...(blockEvidence && { blockEvidence }),
    });
  }
  const reason = await blockedBy(page);
  if (reason) throw new Blocked(reason);
}

async function dismissOptionalOverlay(page) {
  const name = /^(?:reject all(?: cookies)?|decline(?: all)?(?: cookies)?|only (?:essential|necessary)(?: cookies)?|continue without accepting|no thanks)$/i;
  const controls = await page.getByRole('button', { name }).all();
  for (const control of controls.slice(0, 5)) {
    if (await control.isVisible().catch(() => false)) {
      await control.click({ timeout: 650 }).catch(() => {});
    }
  }
}

async function getLinks(page) {
  return page.locator('a[href]').evaluateAll(anchors => anchors.map(anchor => ({
    label: [anchor.innerText, anchor.getAttribute('aria-label'), anchor.title].filter(Boolean).join(' ').trim(),
    url: anchor.href,
    visible: !!anchor.getClientRects().length && getComputedStyle(anchor).visibility !== 'hidden',
    navigation: !!anchor.closest('header, nav, [role="navigation"]'),
    card: !!anchor.closest('article, [data-vin], [class*="vehicle-card" i], [class*="vehicleCard" i], [class*="vehicle-item" i], [class*="inventory-item" i]'),
  })).filter(link => /^https?:\/\//.test(link.url)));
}

async function pageClues(page) {
  const headings = await page.locator('h1, h2').allTextContents();
  const actions = await page.locator('a, button, [role="button"]').evaluateAll(elements =>
    elements
      .filter(element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden')
      .map(element => ({
        label: [element.innerText, element.getAttribute('aria-label'), element.title]
          .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 100),
        url: element.href ? new URL(element.href).origin + new URL(element.href).pathname : '',
      }))
      .filter(action => /new|model|inventory|shop|browse|view|vehicle|available|explore|contact|request|price|info|quote|start|inquire/i.test(action.label)
        && !/^save\b/i.test(action.label))
      .slice(0, 30));
  const visibleFields = await page.locator('input, textarea, select').evaluateAll(elements =>
    elements
      .filter(element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden')
      .map(element => ({
        type: element.type || element.tagName.toLowerCase(),
        hint: [element.getAttribute('aria-label'), element.placeholder, element.name]
          .filter(Boolean).join(' ').slice(0, 100),
      }))
      .slice(0, 20));
  return {
    headings: headings.map(heading => heading.replace(/\s+/g, ' ').trim().slice(0, 100)).slice(0, 8),
    actions,
    visibleFields,
  };
}

function relatedLink(base, candidate, allowSubdomain) {
  const normalized = hostname => hostname.replace(/^(?:www|m|inventory)\./, '');
  const current = new URL(base);
  const target = new URL(candidate);
  const dealership = normalized(current.hostname);
  const destination = normalized(target.hostname);
  return !target.username && !target.password
    && (dealership === destination || (allowSubdomain && destination.endsWith('.' + dealership)));
}

function bestLink(links, base, score, { allowSubdomain = false } = {}) {
  return links
    .filter(link => relatedLink(base, link.url, allowSubdomain) && link.url.split('#')[0] !== base.split('#')[0])
    .map(link => ({ ...link, rank: score(new URL(link.url), link) }))
    .filter(link => link.rank > 0)
    .sort((a, b) => b.rank - a.rank)[0];
}

function inventoryScore(url, { label, visible, navigation }) {
  const pathMatch = inventoryPath.test(url.pathname + url.search);
  if (badInventoryWords.test(label) || /used|preowned|certified|special|research|finance|order|privacy|(?:\.(?:pdf|jpg|png))$/i.test(url.pathname)) return 0;
  if (pathMatch && !newInventoryDirectory.test(url.pathname) && vehiclePath.test(url.pathname + url.search)) return 0;
  const menuLabel = /^(?:new|new vehicles|new inventory|shop (?:all )?new)$/i.test(label);
  const nameMatch = menuLabel || inventoryWords.test(label);
  return pathMatch || nameMatch
    ? (pathMatch ? 8 : 0) + (nameMatch ? 5 : 0) + (visible ? 2 : 0) + (navigation && menuLabel ? 3 : 0)
    : 0;
}

function vehicleScore(url, { label, card, visible }) {
  if (newInventoryDirectory.test(url.pathname)) return 0;
  if (/used[-_/]|preowned|certified|special|finance|research|(?:\.(?:pdf|jpg|png))$/i.test(url.pathname)) return 0;
  const pathMatch = vehiclePath.test(url.pathname + url.search);
  const nameMatch = vehicleTitle.test(label);
  if (!pathMatch && !(nameMatch && visible && (card || /\/(?:vehicle|inventory|new|detail)/i.test(url.pathname)))) return 0;
  return (pathMatch ? 10 : 0) + (nameMatch ? 6 : 0) + (card ? 4 : 0) + (visible ? 2 : 0);
}

async function pollUntil(operation, timeout, interval = 350) {
  const deadline = Date.now() + timeout;
  do {
    const result = await operation();
    if (result) return result;
    if (Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, interval));
  } while (Date.now() < deadline);
}

async function findInventory(page) {
  const find = async () => bestLink(await getLinks(page), page.url(), inventoryScore, { allowSubdomain: true });
  const desktop = await pollUntil(find, 2600);
  if (desktop) return desktop;
  const menus = await page.getByRole('button', { name: /^(?:new(?: vehicles| inventory)?|shop new|menu|open menu|open navigation|toggle navigation|menu toggle)$/i }).all();
  for (const menu of menus.slice(0, 8)) {
    if (!await menu.isVisible()) continue;
    await menu.click({ timeout: 900 }).catch(() => {});
    const link = await pollUntil(find, 900);
    if (link) return link;
  }
}

function findZip(data) {
  if (!data || typeof data !== 'object') return '';
  const postalCode = String(data.postalCode ?? '');
  if (/^\d{5}(?:-\d{4})?$/.test(postalCode)) return postalCode.slice(0, 5);
  for (const value of Object.values(data)) {
    const zip = findZip(value);
    if (zip) return zip;
  }
  return '';
}

async function readZip(page) {
  const scripts = await page.locator('script[type="application/ld+json"]').allTextContents();
  for (const script of scripts) {
    try {
      const zip = findZip(JSON.parse(script));
      if (zip) return zip;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  const address = await page.locator('address, footer, [itemprop="address"]').allTextContents();
  return address.join('\n').match(/\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\s+(\d{5})(?:-\d{4})?\b/)?.[1] ?? '';
}

async function fieldKind(field) {
  const { type, hint, autocomplete } = await field.evaluate(element => ({
    type: element.type,
    autocomplete: element.autocomplete?.split(' ').at(-1),
    hint: [
      ...Array.from(element.labels ?? [], label => label.textContent),
      ...(element.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(id => element.ownerDocument.getElementById(id)?.textContent),
      element.getAttribute('aria-label'),
      element.placeholder,
      element.name,
      element.id,
    ].filter(Boolean).join(' ').replace(/([a-z])([A-Z])/g, '$1 $2'),
  }));
  const byAutocomplete = {
    'given-name': 'first', 'family-name': 'last', name: 'name',
    email: 'email', tel: 'phone', 'tel-national': 'phone', 'postal-code': 'zip',
  };
  if (Object.hasOwn(byAutocomplete, autocomplete)) return byAutocomplete[autocomplete];
  if (/\b(first|given)[ _-]*name\b|\bfname\b/i.test(hint)) return 'first';
  if (/\b(last|family)[ _-]*name\b|\blname\b|\bsurname\b/i.test(hint)) return 'last';
  if (type === 'email' || /e[ _-]?mail/i.test(hint)) return 'email';
  if (type === 'tel' || /phone|mobile|telephone/i.test(hint)) return 'phone';
  if (/zip|postal[ _-]?code/i.test(hint)) return 'zip';
  if (/\bname\b/i.test(hint)) return 'name';
  if (/message|comments?|questions?|inquiry/i.test(hint)) return 'message';
  return '';
}

const groupSelector = 'form, [role="dialog"], dialog, [role="form"]';
const fieldSelector = 'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]), textarea';
async function findForm(page) {
  for (const frame of page.frames()) {
    try {
      for (const group of await frame.locator(groupSelector).all()) {
        if (!await group.isVisible()) continue;
        if (await group.evaluate(element => !!element.closest('header, footer, nav'))) continue;
        const fields = new Map();
        for (const field of await group.locator(fieldSelector).all()) {
          if (!await field.isVisible() || !await field.isEditable()) continue;
          const kind = await fieldKind(field);
          if (kind && !fields.has(kind)) fields.set(kind, field);
        }
        if (!(fields.has('email') && (fields.has('name') || fields.has('first') && fields.has('last')))) continue;
        const button = await findSubmit(group);
        if (button) return { group, fields, button, frame };
      }
    } catch (error) {
      if (!/detached|execution context was destroyed|cannot find context/i.test(error.message)) throw error;
    }
  }
}

async function findSubmit(group) {
  const native = await group.locator('button[type="submit"], input[type="submit"]').all();
  const labeled = await group.getByRole('button', { name: submitWords }).all();
  for (const button of [...native, ...labeled]) {
    if (!await button.isVisible()) continue;
    const label = await controlLabel(button);
    if (!excludedControl.test(label)) return button;
  }
}

async function controlLabel(locator) {
  return locator.evaluate(element => [
    element.getAttribute('aria-label'), element.innerText, element.value, element.title,
  ].filter(Boolean).join(' ').trim());
}

async function openInquiry(page) {
  const controls = new Map();
  for (const pattern of inquiryPriority) {
    for (const frame of page.frames()) {
      for (const control of await frame.getByRole('button', { name: pattern }).or(frame.getByRole('link', { name: pattern })).all()) {
        if (!await control.isVisible().catch(() => false)) continue;
        const metadata = await control.evaluate(element => ({
          label: [element.getAttribute('aria-label'), element.innerText, element.title].filter(Boolean).join(' '),
          href: element.getAttribute('href') ?? '',
          generalNav: !!element.closest('header, nav, footer, form'),
        })).catch(() => null);
        if (!metadata || metadata.generalNav || excludedControl.test(metadata.label) || /^(?:mailto|tel|sms):/i.test(metadata.href)) continue;
        const key = metadata.label + metadata.href;
        if (!controls.has(key)) controls.set(key, control);
      }
    }
  }
  for (const control of [...controls.values()].slice(0, 4)) {
    const clicked = await control.click({ timeout: 2500 }).then(() => true, () => false);
    if (!clicked) continue;
    const form = await pollUntil(() => findForm(page), 3200);
    if (form) return form;
    const reason = await blockedBy(page);
    if (reason) throw new Blocked(reason);
    // A subsequent action must start from the same vehicle page.
    break;
  }
}

async function receipts(page, form) {
  const matches = new Set();
  for (const frame of new Set([page.mainFrame(), form.frame])) {
    const text = await bodyText(frame, 400);
    for (const rawLine of text.split(/\n+/)) {
      const line = rawLine.trim().replace(/\s+/g, ' ');
      const receipt = line.match(receiptWords)?.[0];
      if (receipt) matches.add(receipt);
      if (/^(?:thanks|thank you)[!.]?$/i.test(line) && confirmationFollowup.test(text)) matches.add(line);
    }
  }
  // A short generic “Thank you” counts only inside the submitted form
  // after fields have been removed, or on an explicit confirmation URL.
  const confirmedPath = /\/(?:thank[-_]?you|confirmation|lead[-_]?success)(?:[/.?_-]|$)/i.test(page.url());
  const replacedForm = await form.group.isVisible().catch(() => false)
    && !await form.fields.get('email').isVisible().catch(() => false);
  const text = confirmedPath ? await bodyText(page) : replacedForm ? await form.group.innerText({ timeout: 500 }).catch(() => '') : '';
  if (text.split('\n').some(line => /^(?:thanks|thank you)[!.]?$/i.test(line.trim()))) {
    matches.add('Thank you');
  }
  return matches;
}

async function fill(form, zip, identity) {
  const values = {
    first: 'Test', last: 'Lead', name: 'Test Lead',
    email: identity.email, phone: identity.phone, zip,
    message: 'This is a test inquiry for a hiring assessment. No sales follow-up is needed.',
  };
  for (const [kind, field] of form.fields) {
    if (values[kind]) await field.fill(values[kind], { timeout: 2800 });
  }
  const invalid = await form.group.locator(':invalid').evaluateAll(elements =>
    elements.filter(element => ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)
      && element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden').length);
  if (invalid) throw new Blocked(zip ? 'The form has unsupported or invalid required fields' : 'The form has invalid required fields or the dealership ZIP could not be found');
}

async function run(browser, home, live, identity, result) {
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  try {
    await go(page, home);
    await dismissOptionalOverlay(page);
    let zip = await readZip(page);
    result.stage = 'inventory';
    const inventory = await findInventory(page);
    if (!inventory) throw new Blocked(await blockedBy(page) || 'Could not find the new-vehicle inventory link');
    await go(page, inventory.url);
    result.inventory = safeUrl(page.url());
    await dismissOptionalOverlay(page);
    zip ||= await readZip(page);

    result.stage = 'vehicle';
    const findVehicle = async () => bestLink(await getLinks(page), page.url(), vehicleScore);
    let vehicle = await pollUntil(findVehicle, 9500);
    let openedDetails = false;
    if (!vehicle) {
      const controls = page.locator('a, button, [role="button"]');
      const availability = await controls.evaluateAll(elements => elements.findIndex(element => {
        const label = [element.innerText, element.getAttribute('aria-label'), element.title]
          .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        return element.getClientRects().length
          && getComputedStyle(element).visibility !== 'hidden'
          && /^\d+\s+vehicles?\s+available$/i.test(label);
      }));
      if (availability >= 0) {
        const control = controls.nth(availability);
        result.modelSelection = await controlLabel(control);
        await control.click({ timeout: 3000 });
        vehicle = await pollUntil(findVehicle, 9500);
      }
    }
    if (!vehicle) {
      const controls = page.locator('a, button, [role="button"]');
      const details = await controls.evaluateAll(elements => elements.findIndex(element => {
        const label = [element.innerText, element.getAttribute('aria-label'), element.title]
          .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        return element.getClientRects().length
          && getComputedStyle(element).visibility !== 'hidden'
          && /view all .*vehicle details/i.test(label);
      }));
      if (details >= 0) {
        const control = controls.nth(details);
        result.vehicleAction = await controlLabel(control);
        const previousUrl = page.url();
        await control.click({ timeout: 3000 });
        await pollUntil(() => page.url() !== previousUrl, 5000);
        if (page.url() !== previousUrl) {
          openedDetails = true;
          result.vehicle = safeUrl(page.url());
        } else {
          const expanded = await page.locator('a, button, [role="button"]').evaluateAll(elements =>
            elements.some(element => {
              const label = [element.innerText, element.getAttribute('aria-label'), element.title]
                .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
              return element.getClientRects().length
                && getComputedStyle(element).visibility !== 'hidden'
                && /view less .*vehicle details/i.test(label);
            }));
          if (expanded) result.expandedListing = true;
          else openedDetails = true;
        }
      }
    }
    if (!vehicle && !openedDetails) {
      Object.assign(result, await pageClues(page));
      throw new Blocked(await blockedBy(page) || 'Could not find a vehicle details link');
    }
    if (vehicle) {
      await go(page, vehicle.url);
      result.vehicle = safeUrl(page.url());
    }
    await dismissOptionalOverlay(page);
    zip ||= await readZip(page);

    result.stage = 'inquiry';
    const form = await findForm(page) ?? await openInquiry(page);
    if (!form) {
      Object.assign(result, await pageClues(page));
      throw new Blocked(await blockedBy(page) || 'Could not find a supported inquiry form');
    }
    result.form = form.frame === page.mainFrame() ? 'page' : 'iframe';
    result.fields = [...form.fields.keys()];
    if (!live) {
      result.status = 'inspection-only';
      return;
    }

    const block = await inquiryBlock(page, form);
    if (block) throw new Blocked(block);
    result.stage = 'fill';
    await fill(form, zip, identity);
    const before = await receipts(page, form);
    result.stage = 'submit';
    result.status = 'unconfirmed';
    // Click once. A click can reach the site even when Playwright times out.
    await form.button.click({ timeout: 4000 });
    result.stage = 'receipt';
    const after = await pollUntil(async () => {
      const confirmation = [...await receipts(page, form)].find(line => !before.has(line));
      if (confirmation) return { status: 'confirmed', receipt: confirmation };
      const obstacle = await inquiryBlock(page, form);
      if (obstacle) return { status: 'blocked', reason: obstacle };
    }, 12_000);
    if (after) Object.assign(result, after);
    else result.reason = 'No explicit receipt appeared after clicking submit';
  } catch (error) {
    if (error instanceof Blocked) Object.assign(result, error.details, { status: 'blocked' });
    result.reason = String(error.message).split('\n')[0].replace(/https?:\/\/\S+/g, value => safeUrl(value) || '[URL]');
    if (!live && process.env.INSPECT_SCREENSHOT) {
      await mkdir('artifacts', { recursive: true });
      result.screenshot = 'artifacts/inspection.png';
      await page.screenshot({ path: result.screenshot, fullPage: false }).catch(() => {
        delete result.screenshot;
      });
    }
  } finally {
    await context.close();
  }
}

const args = process.argv.slice(2);
const switches = new Set(['--inspect', '--help']);
const positionals = args.filter(arg => !switches.has(arg));
const usage = 'Usage: npm start -- <dealership-homepage-url> [--inspect]';
if (args.includes('--help')) {
  console.log(usage);
} else if (positionals.length !== 1) {
  console.error(usage);
  process.exitCode = 2;
} else {
  let browser;
  try {
    const home = new URL(positionals[0]);
    if (!['https:', 'http:'].includes(home.protocol) || home.username || home.password) {
      throw new Error('Provide an HTTP(S) homepage URL without embedded credentials');
    }
    const live = !args.includes('--inspect');
    const identity = { email: process.env.TEST_LEAD_EMAIL, phone: process.env.TEST_LEAD_PHONE };
    if (live && (!identity.email || !identity.phone)) {
      throw new Error('Set TEST_LEAD_EMAIL and TEST_LEAD_PHONE to the supplied test details before live runs');
    }
    const result = { status: 'blocked', stage: 'homepage', homepage: safeUrl(home.href) };
    browser = await chromium.launch({
      headless: process.env.SHOW_BROWSER !== '1',
      ...(process.env.BROWSER_CHANNEL && { channel: process.env.BROWSER_CHANNEL }),
      executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
      timeout: 12_000,
    });
    await run(browser, home.href, live, identity, result);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = { confirmed: 0, 'inspection-only': 0, blocked: 3, unconfirmed: 4 }[result.status];
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  } finally {
    await browser?.close();
  }
}
