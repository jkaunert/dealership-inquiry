# Dealership inquiry CLI

Given one dealership homepage URL, this Playwright CLI discovers the new-vehicle inventory and a vehicle detail page, opens the vehicle inquiry form, submits one test lead, and reports the outcome. It uses the site's rendered links and form controls. It makes zero LLM calls.

## Run it

Requires Node.js 20 or newer.

```sh
npm ci
npx playwright install chromium
export TEST_LEAD_EMAIL='email from the assessment'
export TEST_LEAD_PHONE='phone from the assessment'
node inquiry.mjs 'https://dealer-homepage.example/'
```

Replace the two placeholders with the test contact details supplied with the assessment. Set them once. Each run then needs only a homepage URL. It uses Test Lead for the name and looks up the dealership's ZIP when the form has a ZIP field. Use live mode on sites designated for test leads. To exercise discovery without filling or submitting a form, pass `--inspect`. That mode needs no contact details.

On a Mac with Google Chrome installed, run `BROWSER_CHANNEL=chrome SHOW_BROWSER=1 node inquiry.mjs 'https://dealer-homepage.example/' --inspect` to use headed Chrome. Remove `--inspect` for a live test on a site designated for test leads.

The CLI prints JSON with the stage reached and the URLs discovered. Exit code `0` means `confirmed` or `inspection-only`, depending on the mode. Code `3` means `blocked`, `4` means `unconfirmed`, and `2` indicates invalid input or a setup failure. A confirmation is an explicit receipt that appears after the submit click. The CLI makes one submit attempt and reports site verification challenges as blocked.

## Test results

| Public dealership homepage | Browser inspection outcome |
| --- | --- |
| `https://www.longotoyota.com/` | Blocked at the homepage by a browser certificate trust error. |
| `https://www.toyotaofnaperville.com/` | Blocked at the homepage by a browser certificate trust error. |
| `https://www.planetsubaru.com/` | Blocked at the homepage by a browser certificate trust error. |

These were inspection attempts. There were **zero confirmed live dealership submissions** during development.

`npm test` starts a local dealership fixture and executes the CLI against it. The fixture verifies receipt of the actual form POST and all expected fields, plus the inspection, confirmed, unconfirmed, and blocked outcomes.

## Blocker and verification

The inquiry in the fixture opens in an iframe. The first test found that after submission, a denial rendered inside that iframe was reported as unconfirmed because the block check inspected the top-level page. I extended the check to the selected form's frame and reran the test. It now distinguishes a confirmed receipt, a frame-level denial, and a response without a receipt. The fixture recorded one POST per submit run and zero during inspection.

The public inspections reached a separate environment blocker. Both installed Chromium distributions returned `ERR_CERT_AUTHORITY_INVALID` before navigation completed, including on `https://example.com/`. The system HTTP client verified the Cloud proxy's certificate chain and retrieved public homepage markup for Toyota of Naperville and Planet Subaru. This points to a difference in trust configuration between the system HTTP client and Chromium in that environment.

To diagnose the same error elsewhere, first run `node inquiry.mjs https://example.com/ --inspect`. A `blocked` result at the inventory stage means HTTPS worked and the generic site lacks vehicle inventory. A certificate error at the homepage stage calls for a browser environment with a working certificate chain. Then rerun inspection against a dealership homepage.

On a separate machine, HTTPS succeeded for both Toyota of Naperville and Planet Subaru. Planet Subaru returned HTTP 403 at homepage navigation. For Toyota of Naperville, the CLI found `/new-vehicles/` on the dealership homepage. The request redirected to `https://smartpath.toyotaofnaperville.com/inventory`, which returned HTTP 403 before the CLI reached a vehicle page. The CLI reports both URLs and the HTTP status for denial responses, with query strings omitted. The 403 leaves the reason for the refusal open.

The dealer's primary New Vehicles link points directly to its SmartPath subdomain. The initial hostname filter excluded that link. Inventory discovery now considers links on the dealership's own subdomains and prioritizes explicit new-vehicle links in the main navigation. A regression test verifies direct link selection and reporting of a 403 as blocked after a redirect. The live rerun selected SmartPath directly and received HTTP 403 from SmartPath at the inventory stage. No vehicle page or form was reached.

A read-only HTTP check of Galpin Ford retrieved its homepage and new inventory markup. Those pages exposed an inventory directory at `/inventory/new-vehicles/` and detail links of the form `/vehicle/<VIN>/...`. The CLI recognizes both patterns, which the local fixture verifies. In the subsequent live browser run, the homepage itself returned HTTP 403 before the CLI could exercise either pattern. Galpin Ford is recorded as blocked at the homepage stage.

An HTTP 403 alone leaves the cause open. On a denied navigation, the CLI includes `blockEvidence` when the response or page explicitly shows a verification challenge or access restriction. The local fixture checks both a generic 403 and a 403 with a verification message. A subsequent live inspection of the direct SmartPath URL reported an access restriction alongside the 403. The page did not establish the reason for the restriction. For a read-only diagnosis, use `--inspect`. The run stops and reports the denial at the affected stage.

Safari Private Browsing displayed SmartPath's Available New Models page while Toyota's SmartPath cookie notice was still open. The Safari network capture confirmed that the first document request used the exact same SmartPath URL and query parameters and returned HTTP 200 over HTTP/2. The capture recorded no redirect and no request cookie for that document. This makes prior banner acceptance an unlikely requirement for this page load.

A read-only curl request from the Cloud environment used the same full SmartPath inventory URL. TLS verification succeeded and the first response returned HTTP 403 over HTTP/2. That response and the Safari response both passed through CloudFront. A repeat curl request from Terminal on the same Mac as Safari also returned HTTP 403 for the exact URL, with redirect following disabled. This reproduces the difference on one machine. The available evidence leaves open whether Safari took a different network path or the service handled the clients differently.

I also ran a read-only comparison with Playwright's stock WebKit engine in Cloud. With TLS verification enabled, it loaded `https://example.com/` with HTTP 200 and received HTTP 403 from the exact SmartPath inventory URL. Switching to WebKit alone did not resolve the refusal in that environment.

On the same Mac where Safari loaded the exact SmartPath inventory URL, stock Playwright Chrome and WebKit in headed mode each received HTTP 200 for the first document request. Both stayed on the same URL and recorded CloudFront in the response path. This shows the HTTP 403 does not apply to every Playwright browser launch. The full dealership flow remains to be inspected in that configuration.

A subsequent headed Chrome inspection reached the SmartPath inventory page and stopped at vehicle discovery. When the CLI cannot find a vehicle link, it now reports visible headings and a short list of relevant controls, with query strings omitted from URLs. That output identifies the next navigation step for sites that begin with a model selection page.

The SmartPath inspection showed an Available New Models page with buttons labeled by the number of vehicles available. The CLI now clicks the first visible availability button and searches the resulting listings for a vehicle detail link. The local fixture verifies this extra navigation step. The live result after clicking has yet to be checked.

The first live rerun still found no vehicle and reported no model selection. The availability control appears in the page's visible action list but did not match Playwright's button role. The CLI now selects the control from that same visible element set. A fixture with an anchor that has a click handler verifies the change. A new live rerun is pending.

The next live rerun selected a model and showed vehicle cards with View all vehicle details controls that have no link URL. The CLI now clicks the first visible details control and continues to inquiry discovery. A local fixture verifies this extra click. The live result after opening details remains unverified.

The latest read-only run clicked a View all vehicle details control and stayed on `/inventory/search`. The controls then changed to View less, which identifies an expanded listing card. The CLI now reports this as `expandedListing` and keeps the run at vehicle discovery. Set `INSPECT_SCREENSHOT=1` with `--inspect` to save `artifacts/inspection.png` when discovery stalls. This screenshot is local to the machine running the CLI.

For a read-only comparison on the same Mac and network, run `npm run diagnose -- '<full SmartPath URL>' chrome headed` and then `npm run diagnose -- '<full SmartPath URL>' webkit headed`. The diagnostic opens the URL once per invocation and reports its first document response. It uses stock browser settings and does not interact with the page. Compare the output with Safari's main-document response. A browser or launch error is reported separately from an HTTP response.
