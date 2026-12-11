import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { apiRequest, tokenStore } from '../src/api/client.js';

const initialFetch = globalThis.fetch;
const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  },
});
const jwt = (expires) => 'mock.' + Buffer.from(JSON.stringify({ exp: expires })).toString('base64url') + '.mock';
const now = Math.floor(Date.now() / 1000);

afterEach(() => {
  globalThis.fetch = initialFetch;
  tokenStore.clearAll();
});

test('private API calls do not send a guest token', async () => {
  tokenStore.setGuestToken(jwt(now + 300));
  globalThis.fetch = async (_url, request) => {
    assert.equal(request.headers.Authorization, undefined);
    return Response.json({ data: { ok: true } });
  };
  assert.deepEqual(await apiRequest('/example'), { ok: true });
});

test('a temporary refresh failure keeps the rider session available for retry', async () => {
  tokenStore.setUserTokens(jwt(now - 1), 'stored-refresh');
  globalThis.fetch = async (url) => {
    assert.ok(url.endsWith('/auth/refresh'));
    return Response.json({}, { status: 503 });
  };
  await assert.rejects(apiRequest('/example'), { status: 503 });
  assert.equal(tokenStore.getRefreshToken(), 'stored-refresh');
});

test('parallel requests share a single renewal', async () => {
  const fresh = jwt(now + 300);
  let renewals = 0;
  tokenStore.setUserTokens(jwt(now - 1), 'stored-refresh');
  globalThis.fetch = async (url, request) => {
    if (url.endsWith('/auth/refresh')) {
      renewals += 1;
      return Response.json({ data: { accessToken: fresh, refreshToken: 'rotated-refresh' } });
    }
    assert.equal(request.headers.Authorization, 'Bearer ' + fresh);
    return Response.json({ data: { ok: true } });
  };
  await Promise.all([apiRequest('/first'), apiRequest('/second')]);
  assert.equal(renewals, 1);
  assert.equal(tokenStore.getRefreshToken(), 'rotated-refresh');
});
