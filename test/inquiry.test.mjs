import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('navigates, submits through an embedded form and reports only explicit receipts', { timeout: 65_000 }, async () => {
  const submissions = [];
  let mode = 'confirmed';
  const html = (response, body) => response.writeHead(200, { 'Content-Type': 'text/html' }).end(body);
  const server = createServer(async (request, response) => {
    switch (request.url) {
      case '/':
        if (mode === 'challenge') {
          return response.writeHead(403, { 'Content-Type': 'text/html' }).end('<p>Verify you are human</p>');
        }
        if (mode === 'denied') {
          const inventory = 'http://smartpath.localhost:' + server.address().port + '/inventory?type=new';
          return html(response, '<nav><a href="' + inventory + '">New Vehicles</a></nav><a href="/new-vehicles/">Shop New Vehicles 476 New Cars</a>');
        }
        return html(response, '<a href="/used/">Used Vehicles</a><a href="/inventory/new-vehicles/">Shop New Vehicles</a><footer>Exampletown IL 60007</footer>');
      case '/inventory/new-vehicles/':
        if (mode === 'model') {
          return html(response, '<h1>Available New Models</h1><a tabindex="0" onclick="location.href=\'/models/cruiser/\'">27 Vehicles available</a>');
        }
        return html(response, '<a href="/inventory/new-vehicles/model-cruiser/">Browse Cruisers</a><article><a href="/vehicle/1FA6P8TH0T5133909/"><img alt="View vehicle" src="/car.png"></a></article>');
      case '/models/cruiser/':
        return html(response, '<article><button onclick="location.href=\'/vehicle/1FA6P8TH0T5133909/\'">View all 2027 Example Motors Cruiser vehicle details</button></article>');
      case '/inventory?type=new':
        return response.writeHead(302, { Location: '/forbidden/?private=test' }).end();
      case '/forbidden/?private=test':
        return response.writeHead(403).end('Forbidden');
      case '/vehicle/1FA6P8TH0T5133909/':
        return html(response, '<h1>2027 Example Motors Cruiser</h1><button onclick="document.getElementById(\'inquiry\').hidden=false">Request More Information</button><iframe title="Vehicle inquiry" id="inquiry" src="/embedded" hidden></iframe>');
      case '/embedded':
        return html(response, `<form method="post" action="/receive">
          <label>First name <input required name="leadFirst"></label>
          <label>Last name <input required name="leadLast"></label>
          <label>Email <input required type="email" name="mail"></label>
          <label>Phone <input required type="tel" name="telephone"></label>
          <label>ZIP <input required name="postal" pattern="[0-9]{5}"></label>
          <label>Message <textarea name="comment"></textarea></label>
          <button type="submit">Send</button>
        </form>`);
      case '/receive': {
        assert.equal(request.method, 'POST');
        let body = '';
        for await (const chunk of request) body += chunk;
        submissions.push(Object.fromEntries(new URLSearchParams(body)));
        if (mode === 'confirmed') return html(response, '<p>Thank you for your inquiry.</p>');
        if (mode === 'blocked') return html(response, '<title>Access denied</title><p>Access denied</p>');
        return html(response, '<p>Continue browsing</p>');
      }
      default:
        return response.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const homepage = 'http://localhost:' + server.address().port;
  const cli = fileURLToPath(new URL('../inquiry.mjs', import.meta.url));
  async function run(...flags) {
    const child = spawn(process.execPath, [cli, homepage, ...flags], {
      env: { ...process.env, TEST_LEAD_EMAIL: 'lead@example.test', TEST_LEAD_PHONE: '202-555-0147' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'close');
    assert.equal(stderr, '');
    return { code, result: JSON.parse(stdout) };
  }

  try {
    const inspected = await run('--inspect');
    assert.equal(inspected.code, 0);
    assert.equal(inspected.result.status, 'inspection-only');
    assert.equal(submissions.length, 0);

    const confirmed = await run();
    assert.equal(confirmed.code, 0);
    assert.equal(confirmed.result.status, 'confirmed');
    assert.equal(confirmed.result.form, 'iframe');
    assert.match(confirmed.result.receipt, /thank you for your inquiry/i);
    assert.deepEqual(submissions, [{
      leadFirst: 'Test', leadLast: 'Lead', mail: 'lead@example.test', telephone: '202-555-0147',
      postal: '60007',
      comment: 'This is a test inquiry for a hiring assessment. No sales follow-up is needed.',
    }]);

    mode = 'unconfirmed';
    const unconfirmed = await run();
    assert.equal(unconfirmed.code, 4);
    assert.equal(unconfirmed.result.status, 'unconfirmed');

    mode = 'blocked';
    const blocked = await run();
    assert.equal(blocked.code, 3);
    assert.equal(blocked.result.status, 'blocked');
    assert.equal(submissions.length, 3);

    mode = 'model';
    const model = await run('--inspect');
    assert.equal(model.code, 0);
    assert.equal(model.result.status, 'inspection-only');
    assert.equal(model.result.modelSelection, '27 Vehicles available');
    assert.match(model.result.vehicleAction, /view all .*vehicle details/i);
    assert.equal(model.result.vehicle, homepage + '/vehicle/1FA6P8TH0T5133909/');
    assert.equal(submissions.length, 3);

    mode = 'denied';
    const denied = await run('--inspect');
    assert.equal(denied.code, 3);
    assert.equal(denied.result.status, 'blocked');
    assert.equal(denied.result.stage, 'inventory');
    assert.equal(denied.result.httpStatus, 403);
    const inventoryOrigin = 'http://smartpath.localhost:' + server.address().port;
    assert.equal(denied.result.requestedUrl, inventoryOrigin + '/inventory');
    assert.equal(denied.result.responseUrl, inventoryOrigin + '/forbidden/');
    assert.equal(denied.result.blockEvidence, undefined);

    mode = 'challenge';
    const challenge = await run('--inspect');
    assert.equal(challenge.code, 3);
    assert.equal(challenge.result.httpStatus, 403);
    assert.match(challenge.result.blockEvidence, /verification challenge/i);
    assert.equal(submissions.length, 3);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
