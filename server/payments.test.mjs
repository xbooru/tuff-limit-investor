import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { createLavaServer } from './payments.mjs';

const idem = (label) => `${label}-${'x'.repeat(32)}`;

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lava-payments-'));
  const dbPath = path.join(dir, 'payments.sqlite3');
  const zipPath = path.join(dir, 'private-video-player.zip');
  fs.writeFileSync(zipPath, Buffer.from('PK\u0003\u0004lava-fixture-zip'));
  return { dir, dbPath, zipPath };
}

async function start(overrides = {}) {
  const { dir, dbPath, zipPath, ...extra } = overrides;
  const f = dir ? { dir, dbPath, zipPath } : fixture();
  const server = createLavaServer({
    mock: true, dbPath: f.dbPath, videoArchivePath: f.zipPath,
    baseUrl: 'http://127.0.0.1:8787', adminToken: 'admin-secret',
    env: { ALLOWED_ORIGINS: '*' }, ...extra,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { ...f, server, base };
}
async function stop(server) {
  await new Promise((resolve) => server.close(resolve));
  server.closeAllConnections?.();
}
async function req(base, route, { method = 'GET', headers = {}, body } = {}) {
  const response = await fetch(base + route, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let data = null; try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, data, text, headers: response.headers };
}

test('mock: order, idempotency, one license, entitlements, download, restart', async () => {
  const fx = fixture();
  const licenseKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  let { server, base } = await start({ ...fx, privateKeyPem: licenseKey });
  try {
    let r = await req(base, '/api/health'); assert.equal(r.status, 200); assert.equal(r.data.mock, true);
    r = await req(base, '/api/products/video-player'); assert.equal(r.status, 200); assert.equal(r.data.price.amount, '299.00'); assert.equal(r.data.price.currency, 'RUB');
    r = await req(base, '/api/orders', { method: 'POST', body: { pluginId: 'video-player' } }); assert.equal(r.status, 400);
    r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem('idem-aaaa-1111') }, body: { pluginId: 'video-player', price: 1 } });
    assert.equal(r.status, 201); assert.equal(r.data.status, 'pending'); assert.equal(r.data.price.amount, '299.00'); assert.ok(r.data.orderToken.length > 20); assert.ok(!r.data.orderToken.includes(r.data.orderId));
    const orderId = r.data.orderId; const orderToken = r.data.orderToken; const firstUrl = r.data.confirmationUrl;
    assert.match(firstUrl, /\/mock-pay\.html#order=/);
    r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem('idem-aaaa-1111') }, body: { pluginId: 'video-player' } });
    assert.equal(r.status, 401); assert.equal(r.data.orderToken, undefined); assert.equal(r.data.license, undefined);
    r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem('idem-aaaa-1111'), Authorization: `Bearer ${orderToken}` }, body: { pluginId: 'video-player' } });
    assert.equal(r.status, 200); assert.equal(r.data.orderId, orderId); assert.equal(r.data.orderToken, orderToken); assert.equal(r.data.confirmationUrl, firstUrl);
    r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem('idem-aaaa-1111'), Authorization: `Bearer ${orderToken}` }, body: { pluginId: 'other-plugin' } }); assert.equal(r.status, 409);
    r = await req(base, `/api/orders/${orderId}`); assert.equal(r.status, 401);
    r = await req(base, `/api/orders/${orderId}`, { headers: { Authorization: 'Bearer wrong' } }); assert.equal(r.status, 401);
    r = await req(base, `/api/orders/${orderId}/mock-pay`, { method: 'POST' }); assert.equal(r.status, 401);
    r = await req(base, `/api/orders/${orderId}/mock-pay`, { method: 'POST', headers: { Authorization: `Bearer ${orderToken}` } }); assert.equal(r.status, 200);
    r = await req(base, `/api/orders/${orderId}/mock-pay`, { method: 'POST', headers: { Authorization: `Bearer ${orderToken}` } }); assert.equal(r.status, 200);
    r = await req(base, `/api/orders/${orderId}`, { headers: { Authorization: `Bearer ${orderToken}` } });
    assert.equal(r.status, 200); assert.equal(r.data.status, 'paid'); assert.equal(typeof r.data.license, 'string'); assert.equal(server.db.prepare('SELECT COUNT(*) c FROM licenses').get().c, 1);
    const license = r.data.license;
    r = await req(base, '/api/entitlements', { headers: { Authorization: `Bearer ${license}` } }); assert.equal(r.status, 200); assert.equal(r.data.valid, true); assert.equal(r.data.pluginId, 'video-player');
    r = await req(base, '/api/entitlements'); assert.equal(r.status, 401);
    r = await req(base, '/api/plugins/video-player.zip'); assert.equal(r.status, 402);
    r = await req(base, '/api/plugins/video-player.zip', { headers: { Authorization: 'Bearer invalid' } }); assert.equal(r.status, 402);
    r = await req(base, '/api/plugins/video-player.zip', { headers: { Authorization: `Bearer ${license}` } }); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/zip'); assert.equal(r.text, 'PK\u0003\u0004lava-fixture-zip');
    r = await req(base, '/api/admin/orders/' + orderId + '/refund', { method: 'POST' }); assert.equal(r.status, 401);
    r = await req(base, '/api/admin/orders/' + orderId + '/refund', { method: 'POST', headers: { 'X-Admin-Token': 'admin-secret' } }); assert.equal(r.status, 200); assert.equal(r.data.refund.status, 'succeeded');
    assert.equal(server.db.prepare('SELECT COUNT(*) c FROM licenses WHERE status=\'revoked\'').get().c, 1);
    r = await req(base, '/api/entitlements', { headers: { Authorization: `Bearer ${license}` } }); assert.equal(r.status, 200); assert.equal(r.data.valid, false);
    r = await req(base, '/api/plugins/video-player.zip', { headers: { Authorization: `Bearer ${license}` } }); assert.equal(r.status, 403);
    r = await req(base, `/api/orders/${orderId}`, { headers: { Authorization: `Bearer ${orderToken}` } }); assert.equal(r.data.status, 'refunded'); assert.equal(r.data.license, undefined);
    r = await req(base, '/api/admin/orders/' + orderId + '/refund', { method: 'POST', headers: { 'X-Admin-Token': 'admin-secret' } }); assert.equal(r.status, 200); assert.equal(r.data.idempotent, true);
  } finally { await stop(server); }
  // Restart on the same DB: an already-paid order/license must survive.
  let paidToken; let paidOrder; let paidOrderToken;
  ({ server, base } = await start({ ...fx, privateKeyPem: licenseKey }));
  try {
    let r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem('idem-restart-2222') }, body: { pluginId: 'video-player' } });
    assert.equal(r.status, 201); paidOrder = r.data.orderId; const orderToken = r.data.orderToken; paidOrderToken = orderToken;
    await req(base, `/api/orders/${paidOrder}/mock-pay`, { method: 'POST', headers: { Authorization: `Bearer ${orderToken}` } });
    r = await req(base, `/api/orders/${paidOrder}`, { headers: { Authorization: `Bearer ${orderToken}` } }); paidToken = r.data.license; assert.ok(paidToken);
  } finally { await stop(server); }
  ({ server, base } = await start({ ...fx, privateKeyPem: licenseKey }));
  try {
    let r = await req(base, `/api/orders/${paidOrder}`, { headers: { Authorization: `Bearer ${paidOrderToken}` } });
    // the order token was persisted; polling the order works after restart
    assert.equal(r.status, 200); assert.equal(r.data.status, 'paid'); assert.equal(typeof r.data.license, 'string');
    r = await req(base, '/api/entitlements', { headers: { Authorization: `Bearer ${paidToken}` } }); assert.equal(r.status, 200); assert.equal(r.data.valid, true);
    r = await req(base, '/api/plugins/video-player.zip', { headers: { Authorization: `Bearer ${paidToken}` } }); assert.equal(r.status, 200);
  } finally { await stop(server); fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('missing private archive fails closed with 503 after payment', async () => {
  const fx = fixture(); fs.rmSync(fx.zipPath, { force: true });
  const { server, base } = await start(fx);
  try {
    let r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem('idem-no-artifact-1') }, body: { pluginId: 'video-player' } });
    const { orderId, orderToken } = r.data;
    await req(base, `/api/orders/${orderId}/mock-pay`, { method: 'POST', headers: { Authorization: `Bearer ${orderToken}` } });
    r = await req(base, `/api/orders/${orderId}`, { headers: { Authorization: `Bearer ${orderToken}` } });
    r = await req(base, '/api/plugins/video-player.zip', { headers: { Authorization: `Bearer ${r.data.license}` } });
    assert.equal(r.status, 503); assert.equal(r.data.error, 'artifact_unavailable');
  } finally { await stop(server); fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

function fakeYoo() {
  const payments = new Map(); const refunds = new Map(); let seq = 0;
  return {
    payments, refunds,
    async createPayment(body, key) {
      const id = 'pay_' + (++seq); const amount = body.amount; const p = { id, status: 'pending', paid: false, amount, metadata: body.metadata, confirmation: { confirmation_url: 'https://yookassa.test/pay/' + id }, idempotenceKey: key };
      payments.set(id, p); return p;
    },
    async getPayment(id) { return payments.get(id); },
    nextRefundStatus: 'succeeded',
    async createRefund(body, key) {
      const id = 'ref_' + (++seq); const status = this.nextRefundStatus || 'succeeded'; this.nextRefundStatus = 'succeeded';
      const p = { id, status, amount: body.amount, payment_id: body.payment_id, idempotenceKey: key };
      refunds.set(id, p); return p;
    },
    async getRefund(id) { return refunds.get(id); },
  };
}

test('real-mode verification: webhook re-fetches payment, rejects mismatch, settles once, refund revokes', async () => {
  const fx = fixture(); const yoo = fakeYoo();
  const env = { ...process.env, YOOKASSA_SHOP_ID: 'shop', YOOKASSA_SECRET_KEY: 'secret', ALLOWED_ORIGINS: 'https://lava.example', ADMIN_TOKEN: 'admin-secret' };
  const privateKeyPem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const server = createLavaServer({ mock: false, dbPath: fx.dbPath, videoArchivePath: fx.zipPath, baseUrl: 'https://lava.example', adminToken: 'admin-secret', env, yoo, privateKeyPem });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem('idem-real-0001') }, body: { pluginId: 'video-player' } });
    assert.equal(r.status, 201); const orderId = r.data.orderId; const orderToken = r.data.orderToken; assert.equal(r.data.confirmationUrl, 'https://yookassa.test/pay/pay_1');
    const p = [...yoo.payments.values()][0]; assert.equal(p.metadata.order_id, orderId); assert.equal(p.metadata.price_minor, '29900'); assert.equal(p.amount.value, '299.00');
    // forged webhook: provider says the payment is still pending, so no license.
    r = await req(base, '/api/yookassa/webhook', { method: 'POST', body: { event: 'payment.succeeded', object: { id: p.id } } }); assert.equal(r.status, 200);
    r = await req(base, `/api/orders/${orderId}`, { headers: { Authorization: `Bearer ${orderToken}` } }); assert.equal(r.status, 200); assert.equal(r.data.status, 'pending'); assert.equal(r.data.license, undefined);
    // wrong amount in provider response is rejected.
    p.status = 'succeeded'; p.paid = true; p.amount = { value: '1.00', currency: 'RUB' };
    await req(base, '/api/yookassa/webhook', { method: 'POST', body: { event: 'payment.succeeded', object: { id: p.id } } });
    r = await req(base, `/api/orders/${orderId}`, { headers: { Authorization: `Bearer ${orderToken}` } }); assert.equal(r.data.status, 'pending'); assert.equal(server.db.prepare('SELECT COUNT(*) c FROM licenses').get().c, 0);
    // correct response; duplicate webhooks must not mint a second license.
    p.amount = { value: '299.00', currency: 'RUB' };
    await req(base, '/api/yookassa/webhook', { method: 'POST', body: { event: 'payment.succeeded', object: { id: p.id } } });
    await req(base, '/api/yookassa/webhook', { method: 'POST', body: { event: 'payment.succeeded', object: { id: p.id } } });
    r = await req(base, `/api/orders/${orderId}`, { headers: { Authorization: `Bearer ${orderToken}` } }); assert.equal(r.data.status, 'paid'); assert.ok(r.data.license); const license = r.data.license;
    assert.equal(server.db.prepare('SELECT COUNT(*) c FROM licenses').get().c, 1);
    r = await req(base, '/api/entitlements', { headers: { Authorization: `Bearer ${license}` } }); assert.equal(r.data.valid, true);
    // full refund through the provider, license revoked.
    r = await req(base, `/api/admin/orders/${orderId}/refund`, { method: 'POST', headers: { 'X-Admin-Token': 'admin-secret' } }); assert.equal(r.status, 200);
    r = await req(base, `/api/entitlements`, { headers: { Authorization: `Bearer ${license}` } }); assert.equal(r.data.valid, false);
    r = await req(base, `/api/plugins/video-player.zip`, { headers: { Authorization: `Bearer ${license}` } }); assert.equal(r.status, 403);
    // A late/replayed payment.succeeded after refund must not resurrect paid state.
    await req(base, '/api/yookassa/webhook', { method: 'POST', body: { event: 'payment.succeeded', object: { id: p.id } } });
    r = await req(base, `/api/orders/${orderId}`, { headers: { Authorization: `Bearer ${orderToken}` } }); assert.equal(r.data.status, 'refunded'); assert.equal(r.data.license, undefined);
    assert.equal(server.db.prepare('SELECT status FROM orders WHERE id=?').get(orderId).status, 'refunded');
    assert.equal(server.db.prepare('SELECT status FROM licenses WHERE order_id=?').get(orderId).status, 'revoked');
    // canceled payment path on a new order.
    r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem('idem-real-0002') }, body: { pluginId: 'video-player' } });
    const order2 = r.data.orderId; const token2 = r.data.orderToken; const p2 = [...yoo.payments.values()][1];
    p2.status = 'canceled';
    await req(base, '/api/yookassa/webhook', { method: 'POST', body: { event: 'payment.canceled', object: { id: p2.id } } });
    r = await req(base, `/api/orders/${order2}`, { headers: { Authorization: `Bearer ${token2}` } }); assert.equal(r.data.status, 'canceled'); assert.equal(r.data.license, undefined);
    // Pending refund must be reconciled on admin retry even if its webhook was lost.
    r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem('idem-real-0003') }, body: { pluginId: 'video-player' } });
    const order3 = r.data.orderId; const token3 = r.data.orderToken; const p3 = [...yoo.payments.values()][2];
    p3.status = 'succeeded'; p3.paid = true;
    await req(base, '/api/yookassa/webhook', { method: 'POST', body: { event: 'payment.succeeded', object: { id: p3.id } } });
    r = await req(base, `/api/orders/${order3}`, { headers: { Authorization: `Bearer ${token3}` } }); assert.equal(r.data.status, 'paid'); assert.ok(r.data.license);
    yoo.nextRefundStatus = 'pending';
    r = await req(base, `/api/admin/orders/${order3}/refund`, { method: 'POST', headers: { 'X-Admin-Token': 'admin-secret' } }); assert.equal(r.status, 202); assert.equal(r.data.refund.status, 'requested');
    const refund3 = yoo.refunds.get(r.data.refund.provider_refund_id); assert.ok(refund3);
    refund3.status = 'succeeded';
    r = await req(base, `/api/admin/orders/${order3}/refund`, { method: 'POST', headers: { 'X-Admin-Token': 'admin-secret' } }); assert.equal(r.status, 200); assert.equal(r.data.refund.status, 'succeeded');
    r = await req(base, `/api/orders/${order3}`, { headers: { Authorization: `Bearer ${token3}` } }); assert.equal(r.data.status, 'refunded'); assert.equal(r.data.license, undefined);
    // A canceled refund attempt must not block a new attempt or hide the latest refund row.
    r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem('idem-real-0004') }, body: { pluginId: 'video-player' } });
    const order4 = r.data.orderId; const token4 = r.data.orderToken; const p4 = [...yoo.payments.values()][3];
    p4.status = 'succeeded'; p4.paid = true;
    await req(base, '/api/yookassa/webhook', { method: 'POST', body: { event: 'payment.succeeded', object: { id: p4.id } } });
    yoo.nextRefundStatus = 'canceled';
    r = await req(base, `/api/admin/orders/${order4}/refund`, { method: 'POST', headers: { 'X-Admin-Token': 'admin-secret' } }); assert.equal(r.status, 202); assert.equal(r.data.refund.status, 'canceled');
    yoo.nextRefundStatus = 'pending';
    r = await req(base, `/api/admin/orders/${order4}/refund`, { method: 'POST', headers: { 'X-Admin-Token': 'admin-secret' } }); assert.equal(r.status, 202); assert.equal(r.data.refund.status, 'requested');
    const refund4 = yoo.refunds.get(r.data.refund.provider_refund_id); refund4.status = 'succeeded';
    r = await req(base, `/api/admin/orders/${order4}/refund`, { method: 'POST', headers: { 'X-Admin-Token': 'admin-secret' } }); assert.equal(r.status, 200); assert.equal(r.data.refund.status, 'succeeded');
    r = await req(base, `/api/orders/${order4}`, { headers: { Authorization: `Bearer ${token4}` } }); assert.equal(r.data.status, 'refunded'); assert.equal(r.data.license, undefined);
    // mock routes are disabled when mock is off.
    r = await req(base, '/mock-pay.html'); assert.equal(r.status, 404);
    r = await req(base, `/api/orders/${order2}/mock-pay`, { method: 'POST' }); assert.equal(r.status, 404);
    r = await req(base, '/pay-return.html'); assert.equal(r.status, 200);
  } finally { await stop(server); fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('mock HTML pages are served with CSP and mock page carries the warning', async () => {
  const fx = fixture(); const { server, base } = await start(fx);
  try {
    const r = await req(base, '/mock-pay.html'); assert.equal(r.status, 200); assert.match(r.text, /ТЕСТ: оплатить, деньги не списываются/); assert.match(r.headers.get('content-security-policy') || '', /default-src 'self'/);
    const p = await req(base, '/pay-return.html'); assert.equal(p.status, 200); assert.match(p.text, /Оплата обрабатывается/);
  } finally { await stop(server); fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test('security: weak idempotency key, per-client proxy rate limit, bounded webhook input', async () => {
  const fx = fixture(); const yoo = fakeYoo(); let providerCalls = 0;
  const getPayment = yoo.getPayment.bind(yoo);
  yoo.getPayment = async (id) => { providerCalls += 1; return getPayment(id); };
  const env = { ...process.env, YOOKASSA_SHOP_ID: 'shop', YOOKASSA_SECRET_KEY: 'secret', ALLOWED_ORIGINS: 'https://lava.example', ADMIN_TOKEN: 'admin-secret' };
  const privateKeyPem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const server = createLavaServer({ mock: false, dbPath: fx.dbPath, videoArchivePath: fx.zipPath, baseUrl: 'https://lava.example', adminToken: 'admin-secret', env, yoo, privateKeyPem });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': '12345678', 'X-Real-IP': '5.5.5.5' }, body: { pluginId: 'video-player' } });
    assert.equal(r.status, 400);
    for (let i = 0; i < 119; i += 1) {
      r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': 'x', 'X-Real-IP': '5.5.5.5' }, body: { pluginId: 'video-player' } });
      assert.equal(r.status, 400);
    }
    r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': 'x', 'X-Real-IP': '5.5.5.5' }, body: { pluginId: 'video-player' } });
    assert.equal(r.status, 429);
    r = await req(base, '/api/orders', { method: 'POST', headers: { 'Idempotency-Key': 'x', 'X-Real-IP': '6.6.6.6' }, body: { pluginId: 'video-player' } });
    assert.equal(r.status, 400);
    const eventsBefore = server.db.prepare('SELECT COUNT(*) c FROM events').get().c;
    r = await req(base, '/api/yookassa/webhook', { method: 'POST', headers: { 'X-Real-IP': '7.7.7.7' }, body: { event: 'junk', object: { id: 'A'.repeat(900000) } } });
    assert.equal(r.status, 413);
    r = await req(base, '/api/yookassa/webhook', { method: 'POST', headers: { 'X-Real-IP': '7.7.7.7' }, body: { event: 'payment.succeeded', object: { id: 'unknown-payment' } } });
    assert.equal(r.status, 200); assert.equal(r.data.ignored, true);
    assert.equal(providerCalls, 0);
    assert.equal(server.db.prepare('SELECT COUNT(*) c FROM events').get().c, eventsBefore);
  } finally { await stop(server); fs.rmSync(fx.dir, { recursive: true, force: true }); }
});
