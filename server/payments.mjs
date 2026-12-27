// Lava paid-plugin backend: persistent orders → YooKassa/mock payment → signed license → private zip.
// Requires Node 24+ (built-in node:sqlite), no npm dependencies.
// Secrets stay in env on the server; never ship them to the PWA.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, randomBytes, createHash, timingSafeEqual, generateKeyPairSync, createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { isIP } from 'node:net';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');
const PRODUCTS = {
  'video-player': { id: 'video-player', name: 'Видео', priceEnv: 'PRICE_VIDEO_RUB', defaultPrice: 299, archiveEnv: 'VIDEO_ARCHIVE_PATH' },
};
const SESSION_ACTIVE = new Set(['active']);

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const now = () => Date.now();
const rub = (minor) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const safeEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a); const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      plugin_id TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL CHECK(currency='RUB'),
      status TEXT NOT NULL CHECK(status IN ('pending','paid','canceled','refunded')),
      idempotency_key TEXT NOT NULL UNIQUE,
      order_token TEXT NOT NULL,
      buyer_email TEXT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      paid_at INTEGER,
      canceled_at INTEGER,
      refunded_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL CHECK(currency='RUB'),
      status TEXT NOT NULL CHECK(status IN ('pending','succeeded','canceled','refunded')),
      provider_status TEXT,
      idempotence_key TEXT NOT NULL UNIQUE,
      confirmation_url TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS licenses (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
      plugin_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK(status IN ('active','revoked')),
      issued_at INTEGER NOT NULL,
      revoked_at INTEGER,
      revoke_reason TEXT,
      expires_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS refunds (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      payment_id TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL CHECK(currency='RUB'),
      status TEXT NOT NULL CHECK(status IN ('requested','succeeded','canceled')),
      provider_refund_id TEXT UNIQUE,
      idem_key TEXT NOT NULL UNIQUE,
      reason TEXT,
      created_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      type TEXT NOT NULL,
      order_id TEXT,
      payment_id TEXT,
      license_id TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_events_order ON events(order_id);
    CREATE INDEX IF NOT EXISTS idx_events_type_at ON events(type, at);
  `);
  const check = db.prepare('PRAGMA integrity_check').get();
  if (!check || Object.values(check)[0] !== 'ok') { db.close(); throw new Error('sqlite integrity_check failed'); }
  return db;
}

function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (err) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw err; }
}
function event(db, type, { orderId = null, paymentId = null, licenseId = null, payload = {} } = {}) {
  db.prepare('INSERT INTO events (at, type, order_id, payment_id, license_id, payload_json) VALUES (?,?,?,?,?,?)')
    .run(now(), type, orderId, paymentId, licenseId, JSON.stringify(payload));
}

function defaultYoo(env) {
  const base = String(env.YOOKASSA_API_URL || 'https://api.yookassa.ru/v3').replace(/\/$/, '');
  const auth = 'Basic ' + Buffer.from(`${env.YOOKASSA_SHOP_ID || ''}:${env.YOOKASSA_SECRET_KEY || ''}`).toString('base64');
  const timeoutMs = Math.min(60_000, Math.max(1000, Number(env.YOOKASSA_TIMEOUT_MS) || 10_000));
  async function req(method, pathname, body, idempotenceKey) {
    const headers = { Authorization: auth, Accept: 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    if (idempotenceKey) headers['Idempotence-Key'] = idempotenceKey;
    const response = await fetch(base + pathname, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`yookassa_${response.status}`);
    return data;
  }
  return {
    createPayment: (body, key) => req('POST', '/payments', body, key),
    getPayment: (id) => req('GET', `/payments/${encodeURIComponent(id)}`),
    createRefund: (body, key) => req('POST', '/refunds', body, key),
    getRefund: (id) => req('GET', `/refunds/${encodeURIComponent(id)}`),
  };
}

function loadPrivateKey(options, env, mock) {
  let pem = options.privateKeyPem || env.LICENSE_PRIVATE_KEY_PEM || '';
  if (!pem && env.LICENSE_PRIVATE_KEY_PATH) pem = fs.readFileSync(env.LICENSE_PRIVATE_KEY_PATH, 'utf8');
  if (pem) return createPrivateKey(pem.replace(/\\n/g, '\n'));
  if (!mock) throw new Error('LICENSE_PRIVATE_KEY_PEM or LICENSE_PRIVATE_KEY_PATH is required');
  return generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
}
function safeJsonParse(text) { try { return JSON.parse(text); } catch { return null; } }

export function createLavaServer(options = {}) {
  const env = options.env || process.env;
  const mock = options.mock ?? env.MOCK_PAYMENTS === '1';
  if (mock && env.NODE_ENV === 'production') throw new Error('MOCK_PAYMENTS must be disabled in production');
  const baseUrl = String(options.baseUrl ?? env.PUBLIC_BASE_URL ?? '').replace(/\/$/, '');
  const dbPath = options.dbPath || env.PAYMENTS_DB_PATH || path.join(HERE, '..', '.lava-payments', 'payments.sqlite3');
  if (!mock && path.resolve(dbPath).startsWith(path.resolve(HERE, '..') + path.sep)) throw new Error('PAYMENTS_DB_PATH must be outside the repository in production');
  const archivePath = options.videoArchivePath || env.VIDEO_ARCHIVE_PATH || '';
  const adminToken = options.adminToken ?? env.ADMIN_TOKEN ?? '';
  const licenseKey = loadPrivateKey(options, env, mock);
  const licensePublicKey = createPublicKey(licenseKey);
  const yoo = options.yoo || defaultYoo(env);
  if (!mock && (!env.YOOKASSA_SHOP_ID || !env.YOOKASSA_SECRET_KEY)) throw new Error('YOOKASSA_SHOP_ID and YOOKASSA_SECRET_KEY are required when mock payments are disabled');
  if (!mock && !baseUrl) throw new Error('PUBLIC_BASE_URL is required when mock payments are disabled');

  const db = openDatabase(dbPath);
  const allowedOrigins = String(env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean);
  if (!mock && (!env.ALLOWED_ORIGINS || allowedOrigins.includes('*') || allowedOrigins.length === 0)) { db.close(); throw new Error('ALLOWED_ORIGINS must be an explicit allowlist in production'); }
  const buckets = new Map();
  const trustLoopbackProxy = options.trustLoopbackProxy !== false;
  function clientIp(req) {
    const raw = String(req.socket.remoteAddress || '');
    const remote = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
    if (trustLoopbackProxy && (remote === '127.0.0.1' || remote === '::1')) {
      const header = req.headers['x-real-ip'];
      const candidate = Array.isArray(header) ? header[0] : header;
      if (typeof candidate === 'string' && isIP(candidate.trim())) return candidate.trim();
    }
    return remote || 'local';
  }
  function rateLimit(req, key, limit = 300, windowMs = 60_000) {
    const t = now();
    if (buckets.size > 5000) {
      for (const [bucket, value] of buckets) if (value.reset <= t) buckets.delete(bucket);
    }
    const bucketKey = `${key}:${clientIp(req)}`;
    const entry = buckets.get(bucketKey);
    if (!entry || entry.reset <= t) { buckets.set(bucketKey, { count: 1, reset: t + windowMs }); return; }
    entry.count += 1;
    if (entry.count > limit) throw new HttpError(429, 'rate_limited');
  }
  function corsOrigin(req) {
    const origin = req.headers.origin;
    if (allowedOrigins.includes('*')) return '*';
    if (origin && allowedOrigins.includes(origin)) return origin;
    return null;
  }
  function headers(req, extra = {}) {
    const h = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra };
    const origin = corsOrigin(req);
    if (origin) { h['Access-Control-Allow-Origin'] = origin; h['Vary'] = 'Origin'; }
    return h;
  }
  function json(res, req, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, headers(req, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) }));
    res.end(body);
  }
  async function readJson(req, maxBytes = 16_384) {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) throw new HttpError(413, 'body_too_large');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) throw new HttpError(413, 'body_too_large');
      chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (!text) return {};
    const data = safeJsonParse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'invalid_json');
    return data;
  }
  function requireAdmin(req) {
    if (!adminToken || !safeEqual(String(req.headers['x-admin-token'] || ''), adminToken)) throw new HttpError(401, 'admin_unauthorized');
  }
  function bearer(req) {
    const value = String(req.headers.authorization || '');
    return value.startsWith('Bearer ') ? value.slice(7).trim() : '';
  }
  function signLicense(lic) {
    const payload = Buffer.from(JSON.stringify({ v: 1, lid: lic.id, oid: lic.order_id, pid: lic.plugin_id, iat: lic.issued_at }));
    const sig = cryptoSign('sha256', payload, { key: licenseKey, dsaEncoding: 'ieee-p1363' });
    return `${payload.toString('base64url')}.${sig.toString('base64url')}`;
  }
  function verifyLicenseToken(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 2) return null;
    try {
      const payload = Buffer.from(parts[0], 'base64url');
      const sig = Buffer.from(parts[1], 'base64url');
      if (!cryptoVerify('sha256', payload, { key: licensePublicKey, dsaEncoding: 'ieee-p1363' }, sig)) return null;
      const data = JSON.parse(payload.toString('utf8'));
      return data && typeof data.lid === 'string' && typeof data.pid === 'string' ? data : null;
    } catch { return null; }
  }
  const orderById = (id) => db.prepare('SELECT * FROM orders WHERE id=?').get(id);
  const orderByKey = (key) => db.prepare('SELECT * FROM orders WHERE idempotency_key=?').get(key);
  const paymentById = (id) => db.prepare('SELECT * FROM payments WHERE id=?').get(id);
  const paymentByOrder = (orderId) => db.prepare('SELECT * FROM payments WHERE order_id=?').get(orderId);
  const licenseByOrder = (orderId) => db.prepare('SELECT * FROM licenses WHERE order_id=?').get(orderId);
  const licenseById = (id) => db.prepare('SELECT * FROM licenses WHERE id=?').get(id);
  const refundByOrder = (orderId) => db.prepare('SELECT * FROM refunds WHERE order_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(orderId);
  const refundById = (id) => db.prepare('SELECT * FROM refunds WHERE id=?').get(id);
  const refundByProvider = (id) => db.prepare('SELECT * FROM refunds WHERE provider_refund_id=?').get(id);

  function priceFor(item) {
    const raw = Number(env[item.priceEnv] ?? item.defaultPrice);
    if (!Number.isFinite(raw) || raw <= 0) throw new Error('invalid server price');
    const minor = Math.round(raw * 100);
    if (minor <= 0) throw new Error('invalid server price');
    return minor;
  }
  function productView(item) {
    const minor = priceFor(item);
    return { id: item.id, name: item.name, price: { amount: rub(minor), currency: 'RUB' }, available: Boolean(archivePath && fs.existsSync(archivePath)) };
  }
  function orderView(order) {
    return { orderId: order.id, pluginId: order.plugin_id, status: order.status, price: { amount: rub(order.amount_minor), currency: order.currency } };
  }
  function licenseTokenForOrder(order) {
    if (order.status !== 'paid') return undefined;
    const lic = licenseByOrder(order.id);
    if (!lic || !SESSION_ACTIVE.has(lic.status)) return undefined;
    return signLicense(lic);
  }
  function validateRemotePayment(order, payment, remote) {
    if (!remote || typeof remote !== 'object' || remote.id !== payment.id) return false;
    if (remote.status !== 'succeeded' || remote.paid !== true) return false;
    if (!remote.amount || remote.amount.currency !== order.currency) return false;
    if (remote.amount.value !== rub(order.amount_minor)) return false;
    const m = remote.metadata || {};
    return m.order_id === order.id && m.plugin_id === order.plugin_id && m.price_minor === String(order.amount_minor) && m.currency === order.currency;
  }
  function settlePaymentRemote(orderId, remote) {
    return tx(db, () => {
      const order = orderById(orderId); const payment = paymentByOrder(orderId);
      if (!order || !payment) return { ok: false, reason: 'not_found' };
      // Late/replayed successes after refund/cancel/revoke must never resurrect paid state.
      const existingLicense = licenseByOrder(order.id);
      if (order.status === 'refunded' || order.status === 'canceled' || payment.status === 'refunded' || payment.status === 'canceled' || existingLicense?.status === 'revoked') return { ok: true, noop: true };
      if (payment.status === 'succeeded' || order.status === 'paid') return { ok: true, license: existingLicense };
      if (!validateRemotePayment(order, payment, remote)) return { ok: false, reason: 'mismatch' };
      const t = now();
      const pChanged = db.prepare("UPDATE payments SET status='succeeded', provider_status=?, updated_at=? WHERE id=? AND status='pending'").run(String(remote.status), t, payment.id).changes;
      const oChanged = db.prepare("UPDATE orders SET status='paid', paid_at=?, updated_at=? WHERE id=? AND status='pending'").run(t, t, order.id).changes;
      if (pChanged !== 1 || oChanged !== 1) throw new Error('payment state changed concurrently');
      let lic = existingLicense;
      if (!lic) {
        const id = randomUUID();
        const payload = { v: 1, lid: id, oid: order.id, pid: order.plugin_id, iat: t };
        const stable = Buffer.from(JSON.stringify(payload)).toString('base64url');
        db.prepare("INSERT INTO licenses (id, order_id, plugin_id, token_hash, status, issued_at) VALUES (?,?,?,?, 'active', ?)").run(id, order.id, order.plugin_id, sha256(stable), t);
        lic = licenseById(id);
        event(db, 'payment_succeeded', { orderId: order.id, paymentId: payment.id });
        event(db, 'license_issued', { orderId: order.id, licenseId: id, payload: { pluginId: order.plugin_id } });
      } else if (lic.status !== 'active') return { ok: false, reason: 'license_inactive' };
      return { ok: true, license: lic };
    });
  }
  function cancelPaymentRemote(orderId, remote) {
    return tx(db, () => {
      const order = orderById(orderId); const payment = paymentByOrder(orderId);
      if (!order || !payment) return { ok: false };
      if (!remote || remote.id !== payment.id || remote.status !== 'canceled') return { ok: false };
      if (order.status === 'pending' && payment.status === 'pending') {
        const t = now();
        db.prepare("UPDATE payments SET status='canceled', provider_status=?, updated_at=? WHERE id=?").run(String(remote.status), t, payment.id);
        db.prepare("UPDATE orders SET status='canceled', canceled_at=?, updated_at=? WHERE id=?").run(t, t, order.id);
        event(db, 'payment_canceled', { orderId: order.id, paymentId: payment.id });
      }
      return { ok: true };
    });
  }

  async function createPaymentForOrder(order, item) {
    const t = now();
    if (mock) {
      const id = 'mock_' + randomUUID();
      const confirmationUrl = `${baseUrl}/mock-pay.html#order=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.order_token)}`;
      tx(db, () => {
        db.prepare("INSERT INTO payments (id, order_id, amount_minor, currency, status, provider_status, idempotence_key, confirmation_url, created_at, updated_at) VALUES (?,?,?,?,'pending','mock_pending',?,?,?,?)")
          .run(id, order.id, order.amount_minor, order.currency, order.id, confirmationUrl, t, t);
        event(db, 'payment_created', { orderId: order.id, paymentId: id });
      });
      return paymentByOrder(order.id);
    }
    let remote;
    try {
      remote = await yoo.createPayment({
        amount: { value: rub(order.amount_minor), currency: order.currency },
        capture: true,
        confirmation: { type: 'redirect', return_url: `${baseUrl}/pay-return.html?order=${encodeURIComponent(order.id)}` },
        description: `Lava: плагин «${item.name}»`,
        metadata: { order_id: order.id, plugin_id: order.plugin_id, price_minor: String(order.amount_minor), currency: order.currency },
      }, order.id);
    } catch { throw new HttpError(502, 'payment_provider_unavailable'); }
    if (!remote || typeof remote.id !== 'string' || !remote.confirmation || typeof remote.confirmation.confirmation_url !== 'string') throw new HttpError(502, 'payment_provider_invalid_response');
    const inserted = tx(db, () => {
      db.prepare("INSERT OR IGNORE INTO payments (id, order_id, amount_minor, currency, status, provider_status, idempotence_key, confirmation_url, created_at, updated_at) VALUES (?,?,?,?,'pending',?,?,?,?,?)")
        .run(remote.id, order.id, order.amount_minor, order.currency, String(remote.status || 'pending'), order.id, remote.confirmation.confirmation_url, t, t);
      event(db, 'payment_created', { orderId: order.id, paymentId: remote.id });
      return paymentByOrder(order.id);
    });
    if (!inserted || inserted.id !== remote.id) throw new HttpError(502, 'payment_provider_inconsistent');
    return inserted;
  }

  function mockPay(order) {
    return tx(db, () => {
      const fresh = orderById(order.id); const payment = paymentByOrder(order.id);
      if (!fresh || !payment) return { ok: false, status: 404 };
      if (fresh.status === 'paid' || payment.status === 'succeeded') return { ok: true, status: 200 };
      if (fresh.status !== 'pending' || payment.status !== 'pending') return { ok: false, status: 409 };
      const t = now();
      db.prepare("UPDATE payments SET status='succeeded', provider_status='mock_succeeded', updated_at=? WHERE id=?").run(t, payment.id);
      db.prepare("UPDATE orders SET status='paid', paid_at=?, updated_at=? WHERE id=?").run(t, t, fresh.id);
      let lic = licenseByOrder(fresh.id);
      if (!lic) {
        const id = randomUUID();
        const payload = { v: 1, lid: id, oid: fresh.id, pid: fresh.plugin_id, iat: t };
        const stable = Buffer.from(JSON.stringify(payload)).toString('base64url');
        db.prepare("INSERT INTO licenses (id, order_id, plugin_id, token_hash, status, issued_at) VALUES (?,?,?,?,'active',?)").run(id, fresh.id, fresh.plugin_id, sha256(stable), t);
        event(db, 'payment_succeeded', { orderId: fresh.id, paymentId: payment.id });
        event(db, 'license_issued', { orderId: fresh.id, licenseId: id, payload: { pluginId: fresh.plugin_id } });
      }
      return { ok: true, status: 200 };
    });
  }

  function entitlement(req) {
    const token = bearer(req);
    if (!token) return { ok: false, http: 402, body: { valid: false, error: 'payment_required' } };
    const payload = verifyLicenseToken(token);
    if (!payload) return { ok: false, http: 401, body: { valid: false, error: 'invalid_token' } };
    const lic = licenseById(payload.lid);
    if (!lic) return { ok: false, http: 403, body: { valid: false, error: 'unknown_license' } };
    const order = orderById(lic.order_id);
    if (lic.status !== 'active' || lic.plugin_id !== payload.pid || !order || order.status !== 'paid') return { ok: false, http: 403, body: { valid: false, error: 'license_inactive' } };
    return { ok: true, http: 200, body: { valid: true, pluginId: lic.plugin_id, status: 'active' }, license: lic, token };
  }

  function finalizeRefundTx(refundId, remote) {
    return tx(db, () => {
      const refund = refundById(refundId);
      if (!refund) return { ok: false, status: 404 };
      if (refund.status === 'succeeded') return { ok: true, refund };
      if (!remote || remote.id !== refund.provider_refund_id || remote.status !== 'succeeded') return { ok: false, status: 409 };
      const amountOk = remote.amount && remote.amount.currency === refund.currency && remote.amount.value === rub(refund.amount_minor);
      if (!amountOk || remote.payment_id !== refund.payment_id) return { ok: false, status: 409 };
      const t = now();
      db.prepare("UPDATE refunds SET status='succeeded', completed_at=? WHERE id=?").run(t, refund.id);
      db.prepare("UPDATE orders SET status='refunded', refunded_at=?, updated_at=? WHERE id=?").run(t, t, refund.order_id);
      db.prepare("UPDATE payments SET status='refunded', updated_at=? WHERE id=?").run(t, refund.payment_id);
      db.prepare("UPDATE licenses SET status='revoked', revoked_at=?, revoke_reason='refund' WHERE order_id=? AND status='active'").run(t, refund.order_id);
      event(db, 'refund_succeeded', { orderId: refund.order_id, paymentId: refund.payment_id, payload: { refundId: refund.id } });
      event(db, 'license_revoked', { orderId: refund.order_id, licenseId: licenseByOrder(refund.order_id)?.id || null, payload: { reason: 'refund' } });
      return { ok: true, refund: refundById(refund.id) };
    });
  }

  async function approveRefund(order, payment) {
    const existing = refundByOrder(order.id);
    if (existing && (existing.status === 'succeeded' || existing.status === 'requested')) {
      if (existing.status === 'requested' && !mock) {
        // Reconcile a pending refund on admin retry even if the webhook was lost.
        try {
          const remote = await yoo.getRefund(existing.provider_refund_id);
          if (remote && remote.status === 'succeeded') finalizeRefundTx(existing.id, remote);
          else if (remote && remote.status === 'canceled') tx(db, () => { db.prepare("UPDATE refunds SET status='canceled' WHERE id=?").run(existing.id); });
        } catch { /* provider may be temporarily unavailable; keep requested */ }
      }
      return refundById(existing.id);
    }
    const t = now();
    const refundId = randomUUID();
    const refundIdemKey = existing ? `refund:${order.id}:${refundId}` : `refund:${order.id}`;
    if (mock) {
      const providerId = 'mock_refund_' + randomUUID();
      tx(db, () => {
        db.prepare("INSERT INTO refunds (id, order_id, payment_id, amount_minor, currency, status, provider_refund_id, idem_key, reason, created_at) VALUES (?,?,?,?,?, 'requested', ?,?,?,?)")
          .run(refundId, order.id, payment.id, order.amount_minor, order.currency, providerId, `refund:${order.id}`, 'admin_refund', t);
        event(db, 'refund_requested', { orderId: order.id, paymentId: payment.id, payload: { refundId } });
      });
      finalizeRefundTx(refundId, { id: providerId, status: 'succeeded', amount: { value: rub(order.amount_minor), currency: 'RUB' }, payment_id: payment.id });
      return refundById(refundId);
    }
    let remote;
    try {
      remote = await yoo.createRefund({ payment_id: payment.id, amount: { value: rub(order.amount_minor), currency: 'RUB' }, description: 'Возврат Lava «Видео»' }, refundIdemKey);
    } catch { throw new HttpError(502, 'refund_provider_unavailable'); }
    if (!remote || typeof remote.id !== 'string') throw new HttpError(502, 'refund_provider_invalid_response');
    tx(db, () => {
      db.prepare("INSERT OR IGNORE INTO refunds (id, order_id, payment_id, amount_minor, currency, status, provider_refund_id, idem_key, reason, created_at) VALUES (?,?,?,?,?, 'requested', ?,?,?,?)")
        .run(refundId, order.id, payment.id, order.amount_minor, order.currency, remote.id, refundIdemKey, 'admin_refund', t);
      event(db, 'refund_requested', { orderId: order.id, paymentId: payment.id, payload: { refundId } });
    });
    if (String(remote.status) === 'succeeded') finalizeRefundTx(refundId, remote);
    else if (String(remote.status) === 'canceled') tx(db, () => { db.prepare("UPDATE refunds SET status='canceled' WHERE id=?").run(refundId); });
    return refundById(refundId);
  }

  function sendPage(res, req, file, mockOnly = false) {
    if (mockOnly && !mock) throw new HttpError(404, 'not_found');
    const fp = path.join(PUBLIC_DIR, file);
    if (!fs.existsSync(fp)) throw new HttpError(404, 'not_found');
    const html = fs.readFileSync(fp, 'utf8');
    res.writeHead(200, headers(req, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'", 'Referrer-Policy': 'no-referrer', 'Content-Length': Buffer.byteLength(html) }));
    res.end(html);
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, headers(req, { 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,Authorization,Idempotency-Key,X-Admin-Token' })); return res.end(); }
      const url = new URL(req.url, 'http://local');
      const p = url.pathname;
      if (req.method === 'GET' && p === '/api/health') return json(res, req, 200, { ok: true, mock });
      if (req.method === 'GET' && p === '/mock-pay.html') return sendPage(res, req, 'mock-pay.html', true);
      if (req.method === 'GET' && p === '/pay-return.html') return sendPage(res, req, 'pay-return.html');
      if (req.method === 'GET' && p.startsWith('/api/products/')) {
        const item = PRODUCTS[p.slice('/api/products/'.length)];
        if (!item) return json(res, req, 404, { error: 'unknown_plugin' });
        return json(res, req, 200, productView(item));
      }
      if (req.method === 'POST' && p === '/api/orders') {
        rateLimit(req, 'orders', 120);
        const key = String(req.headers['idempotency-key'] || '');
        if (key.length < 32 || key.length > 128) throw new HttpError(400, 'idempotency_key_required');
        const body = await readJson(req, 4096);
        const pluginId = body.pluginId;
        const existing = orderByKey(key);
        if (existing) {
          if (!safeEqual(bearer(req), existing.order_token)) throw new HttpError(401, 'order_unauthorized');
          if (existing.plugin_id !== pluginId) throw new HttpError(409, 'idempotency_conflict');
          const existingItem = PRODUCTS[existing.plugin_id];
          let payment = paymentByOrder(existing.id);
          if (!payment && existing.status === 'pending') payment = await createPaymentForOrder(existing, existingItem);
          const license = licenseTokenForOrder(existing);
          return json(res, req, 200, { ...orderView(existing), orderToken: existing.order_token, confirmationUrl: payment?.confirmation_url || null, ...(license ? { license } : {}) });
        }
        const item = PRODUCTS[pluginId];
        if (!item) return json(res, req, 404, { error: 'unknown_plugin' });
        const amount = priceFor(item);
        const id = randomUUID(); const orderToken = randomBytes(32).toString('base64url'); const t = now();
        tx(db, () => {
          db.prepare("INSERT INTO orders (id, plugin_id, amount_minor, currency, status, idempotency_key, order_token, created_at, updated_at) VALUES (?,?,?,?,'pending',?,?,?,?)")
            .run(id, item.id, amount, 'RUB', key, orderToken, t, t);
          event(db, 'order_created', { orderId: id, payload: { pluginId: item.id, amountMinor: amount, currency: 'RUB' } });
        });
        let order = orderById(id);
        let payment = paymentByOrder(id);
        if (!payment) payment = await createPaymentForOrder(order, item);
        order = orderById(id);
        return json(res, req, 201, { ...orderView(order), orderToken, confirmationUrl: payment.confirmation_url });
      }
      let m = /^\/api\/orders\/([\w-]+)$/.exec(p);
      if (req.method === 'GET' && m) {
        rateLimit(req, 'order-poll', 300);
        const order = orderById(m[1]);
        const token = bearer(req);
        if (!order) return json(res, req, 404, { error: 'not_found' });
        if (!safeEqual(token, order.order_token)) throw new HttpError(401, 'order_unauthorized');
        if (!mock && order.status === 'pending') {
          const payment = paymentByOrder(order.id);
          if (payment && payment.status === 'pending') {
            try {
              const remote = await yoo.getPayment(payment.id);
              if (remote && remote.status === 'succeeded') settlePaymentRemote(order.id, remote);
              else if (remote && remote.status === 'canceled') cancelPaymentRemote(order.id, remote);
            } catch { /* pending stays pending */ }
          }
        }
        const fresh = orderById(order.id);
        const license = licenseTokenForOrder(fresh);
        return json(res, req, 200, { ...orderView(fresh), ...(license ? { license } : {}) });
      }
      m = /^\/api\/orders\/([\w-]+)\/mock-pay$/.exec(p);
      if (req.method === 'POST' && m) {
        if (!mock) throw new HttpError(404, 'not_found');
        const order = orderById(m[1]);
        if (!order) return json(res, req, 404, { error: 'not_found' });
        if (!safeEqual(bearer(req), order.order_token)) throw new HttpError(401, 'order_unauthorized');
        const result = mockPay(order);
        if (!result.ok) return json(res, req, result.status, { error: 'order_not_payable' });
        return json(res, req, 200, { orderId: order.id, status: 'paid' });
      }
      m = /^\/api\/admin\/orders\/([\w-]+)\/refund$/.exec(p);
      if (req.method === 'POST' && m) {
        rateLimit(req, 'admin', 60);
        requireAdmin(req);
        const order = orderById(m[1]);
        if (!order) return json(res, req, 404, { error: 'not_found' });
        if (order.status === 'refunded') return json(res, req, 200, { refund: refundByOrder(order.id) || null, idempotent: true });
        if (order.status === 'pending' || order.status === 'canceled') throw new HttpError(409, 'order_not_refundable');
        const payment = paymentByOrder(order.id);
        if (!payment || payment.status !== 'succeeded') throw new HttpError(409, 'payment_not_refundable');
        const refund = await approveRefund(order, payment);
        return json(res, req, refund?.status === 'succeeded' ? 200 : 202, { refund });
      }
      m = /^\/api\/admin\/licenses\/([\w-]+)\/revoke$/.exec(p);
      if (req.method === 'POST' && m) {
        rateLimit(req, 'admin', 60);
        requireAdmin(req);
        const lic = licenseById(m[1]);
        if (!lic) return json(res, req, 404, { error: 'not_found' });
        if (lic.status !== 'revoked') {
          tx(db, () => {
            db.prepare("UPDATE licenses SET status='revoked', revoked_at=?, revoke_reason='admin' WHERE id=?").run(now(), lic.id);
            event(db, 'license_revoked', { orderId: lic.order_id, licenseId: lic.id, payload: { reason: 'admin' } });
          });
        }
        return json(res, req, 200, { licenseId: lic.id, status: 'revoked' });
      }
      if (req.method === 'POST' && p === '/api/yookassa/webhook') {
        rateLimit(req, 'webhook', 300);
        const body = await readJson(req, 8192);
        if (mock) return json(res, req, 400, { error: 'webhook_disabled_in_mock' });
        const type = body?.event; const id = body?.object?.id;
        const allowedEvents = new Set(['payment.succeeded', 'payment.canceled', 'refund.succeeded']);
        if (typeof type !== 'string' || !allowedEvents.has(type) || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) return json(res, req, 200, { ok: true, ignored: true });
        const known = (type === 'refund.succeeded') ? refundByProvider(id) : paymentById(id);
        if (!known) return json(res, req, 200, { ok: true, ignored: true });
        tx(db, () => event(db, 'webhook_received', { payload: { event: type, providerObjectId: id } }));
        if (type === 'payment.succeeded' || type === 'payment.canceled') {
          let remote;
          try { remote = await yoo.getPayment(id); } catch { return json(res, req, 200, { ok: true, ignored: true }); }
          const orderId = remote?.metadata?.order_id;
          const order = typeof orderId === 'string' ? orderById(orderId) : null;
          const payment = order ? paymentByOrder(order.id) : null;
          if (!order || !payment || remote?.id !== payment.id) return json(res, req, 200, { ok: true, ignored: true });
          if (type === 'payment.succeeded') settlePaymentRemote(order.id, remote);
          else cancelPaymentRemote(order.id, remote);
          return json(res, req, 200, { ok: true });
        }
        if (type === 'refund.succeeded') {
          let remote;
          try { remote = await yoo.getRefund(id); } catch { return json(res, req, 200, { ok: true, ignored: true }); }
          const refund = refundByProvider(id);
          if (refund && remote?.id === refund.provider_refund_id) finalizeRefundTx(refund.id, remote);
          return json(res, req, 200, { ok: true });
        }
        return json(res, req, 200, { ok: true, ignored: true });
      }
      if (req.method === 'GET' && p === '/api/entitlements') {
        rateLimit(req, 'entitlements', 300);
        const result = entitlement(req);
        const status = result.http === 402 ? 401 : result.http === 403 ? 200 : result.http;
        return json(res, req, status, result.body);
      }
      m = /^\/api\/plugins\/([\w-]+)\.zip$/.exec(p);
      if (req.method === 'GET' && m) {
        rateLimit(req, 'download', 120);
        const item = PRODUCTS[m[1]];
        if (!item) return json(res, req, 404, { error: 'unknown_plugin' });
        const result = entitlement(req);
        if (!result.ok) {
          tx(db, () => event(db, 'download_denied', { payload: { pluginId: item.id, reason: result.body?.error || 'denied' } }));
          return json(res, req, result.http === 401 ? 402 : result.http, result.body);
        }
        if (result.license.plugin_id !== item.id) {
          tx(db, () => event(db, 'download_denied', { payload: { pluginId: item.id, reason: 'wrong_plugin' } }));
          return json(res, req, 403, { valid: false, error: 'wrong_plugin' });
        }
        let stat;
        try { stat = archivePath ? fs.statSync(archivePath) : null; } catch { stat = null; }
        if (!archivePath || !stat || !stat.isFile()) {
          tx(db, () => event(db, 'download_denied', { orderId: result.license.order_id, licenseId: result.license.id, payload: { pluginId: item.id, reason: 'artifact_unavailable' } }));
          return json(res, req, 503, { error: 'artifact_unavailable' });
        }
        tx(db, () => event(db, 'download_granted', { orderId: result.license.order_id, licenseId: result.license.id, payload: { pluginId: item.id } }));
        res.writeHead(200, headers(req, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="video-player.zip"', 'Content-Length': stat.size }));
        fs.createReadStream(archivePath).pipe(res);
        return;
      }
      throw new HttpError(404, 'not_found');
    } catch (err) {
      if (res.headersSent) { try { res.destroy(); } catch { /* ignore */ } return; }
      if (err instanceof HttpError) return json(res, req, err.status, { error: err.code });
      return json(res, req, 500, { error: 'server_error' });
    }
  });
  server.db = db;
  server.requestTimeout = Math.min(60_000, Math.max(1000, Number(env.HTTP_REQUEST_TIMEOUT_MS) || 15_000));
  server.headersTimeout = Math.min(server.requestTimeout, 10_000);
  server.keepAliveTimeout = 5_000;
  server.closeDb = () => { try { db.close(); } catch { /* ignore */ } };
  server.on('close', () => { if (options.closeDbOnServerClose !== false) server.closeDb(); });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mock = process.env.MOCK_PAYMENTS === '1';
  if (mock && process.env.NODE_ENV === 'production') throw new Error('MOCK_PAYMENTS must be disabled in production');
  if (!mock && !process.env.VIDEO_ARCHIVE_PATH) throw new Error('VIDEO_ARCHIVE_PATH is required in production');
  const server = createLavaServer();
  const port = Number(process.env.PORT || 8787);
  server.listen(port, '127.0.0.1', () => console.log(`Lava payments backend on 127.0.0.1:${port} (${mock ? 'mock' : 'YooKassa'})`));
}
