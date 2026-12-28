import { getApps, initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getDatabase } from 'firebase/database';
import { api } from './api.js';

// Live ESM bindings populated after initFirebase() fetches config from the server (/api/config/firebase).
// No Firebase keys are read from client/.env or baked into the Vite bundle.
export let app = null;
export let auth = null;
export let db = null;
export let isFirebaseConfigured = false;
export let isRtdbConfigured = false;

let initPromise = null;
let lastError = null;
let missingFields = [];

export function getFirebaseAuth() {
  return auth;
}

export function getFirebaseDb() {
  return db;
}

export function getFirebaseStatus() {
  return {
    app,
    auth,
    db,
    isFirebaseConfigured,
    isRtdbConfigured,
    missingFields,
    error: lastError
  };
}

/**
 * Fetch Firebase Web App configuration from the Express server (which reads root `.env`)
 * and initialize Firebase App, Auth, and Realtime Database.
 */
export async function initFirebase({ force = false } = {}) {
  if (initPromise && !force) return initPromise;
  if (force) {
    initPromise = null;
    lastError = null;
  }

  initPromise = (async () => {
    try {
      const payload = await api.getFirebaseConfig();
      const cfg = payload?.config || {};
      missingFields = Array.isArray(payload?.missingFields) ? payload.missingFields : [];
      isFirebaseConfigured = Boolean(payload?.configured && cfg.apiKey && cfg.projectId && cfg.appId);
      isRtdbConfigured = Boolean(payload?.rtdbConfigured && isFirebaseConfigured && cfg.databaseURL);

      if (!isFirebaseConfigured) {
        app = null;
        auth = null;
        db = null;
        lastError = 'Firebase is not configured in the root .env file on the server.';
        return getFirebaseStatus();
      }

      app = getApps().length > 0 ? getApps()[0] : initializeApp(cfg);
      auth = getAuth(app);
      // Only initialize RTDB when databaseURL is provided in root .env (never guess a region URL).
      db = isRtdbConfigured ? getDatabase(app) : null;
      lastError = isRtdbConfigured
        ? null
        : 'Firebase Realtime Database URL is missing. Add FIREBASE_DATABASE_URL (or VITE_FIREBASE_DATABASE_URL) to the root .env file and restart the server.';

      return getFirebaseStatus();
    } catch (err) {
      lastError = err?.message || 'Failed to load Firebase configuration from the server.';
      return getFirebaseStatus();
    }
  })();

  return initPromise;
}
