import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, readFirebaseClientConfig } from '../src/index.js';

test('readFirebaseClientConfig prefers FIREBASE_*, falls back to VITE_FIREBASE_*, trims whitespace, and reports missing fields', () => {
  const result = readFirebaseClientConfig({
    FIREBASE_API_KEY: '  primary-key  ',
    VITE_FIREBASE_API_KEY: 'fallback-key',
    VITE_FIREBASE_AUTH_DOMAIN: 'example.firebaseapp.com',
    VITE_FIREBASE_PROJECT_ID: 'demo-project',
    VITE_FIREBASE_APP_ID: '1:123:web:abc',
    UNRELATED_SECRET: 'must-not-appear'
  });

  assert.equal(result.configured, true);
  assert.equal(result.rtdbConfigured, false);
  assert.equal(result.config.apiKey, 'primary-key');
  assert.equal(result.config.authDomain, 'example.firebaseapp.com');
  assert.equal(result.config.databaseURL, '');
  assert.equal(result.missingFields.length, 1);
  assert.match(result.missingFields[0], /FIREBASE_DATABASE_URL/);
  assert.equal('UNRELATED_SECRET' in result.config, false);
});

test('GET /api/config/firebase serves only Firebase client keys with Cache-Control: no-store', async () => {
  const app = createApp({
    env: {
      FIREBASE_API_KEY: 'test-api-key',
      FIREBASE_AUTH_DOMAIN: 'test-proj.firebaseapp.com',
      FIREBASE_DATABASE_URL: 'https://test-proj-default-rtdb.firebaseio.com',
      FIREBASE_PROJECT_ID: 'test-proj',
      FIREBASE_APP_ID: '1:999:web:test',
      OTHER_SERVER_SECRET: 'top-secret'
    }
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/api/config/firebase`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');

    const body = await res.json();
    assert.equal(body.configured, true);
    assert.equal(body.rtdbConfigured, true);
    assert.deepEqual(body.missingFields, []);
    assert.equal(body.config.databaseURL, 'https://test-proj-default-rtdb.firebaseio.com');
    assert.equal(JSON.stringify(body).includes('top-secret'), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
