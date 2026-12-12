const SCOPE = 'https://www.googleapis.com/auth/drive.file openid email profile';
const STORAGE_KEY = 'salami_google_session';

export function isGoogleConfigured() {
  return Boolean(import.meta.env.VITE_GOOGLE_CLIENT_ID);
}

let tokenClient = null;
let cachedToken = null;
let tokenExpiresAt = 0;
let cachedUser = null;

// Restore the last session so a page reload / app relaunch doesn't silently stop syncing.
// Google access tokens are short-lived (~1 hour) and only cover drive.file.
(function restoreSession() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return;
    const saved = JSON.parse(raw);
    cachedUser = saved.user || null;
    if (saved.token && Number(saved.expiresAt) > Date.now()) {
      cachedToken = saved.token;
      tokenExpiresAt = Number(saved.expiresAt);
    }
  } catch {
    // ignore corrupt storage
  }
})();

function persistSession() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ token: cachedToken, expiresAt: tokenExpiresAt, user: cachedUser })
    );
  } catch {
    // storage unavailable (private mode) — session just won't survive reloads
  }
}

export function getAccessToken() {
  if (cachedToken && Date.now() < tokenExpiresAt - 60_000) {
    return cachedToken;
  }
  return null;
}

/** The last Google user who signed in on this device (kept even after the token expires). */
export function getStoredUser() {
  return cachedUser;
}

/** True when someone signed in before but the token has expired — UI should offer "Reconnect". */
export function needsReconnect() {
  return Boolean(cachedUser) && !getAccessToken();
}

/** Called when Google rejects the token (401) so the app stops retrying with it. */
export function expireToken() {
  cachedToken = null;
  tokenExpiresAt = 0;
  persistSession();
}

export function clearSession() {
  cachedToken = null;
  tokenExpiresAt = 0;
  cachedUser = null;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Prompts Google OAuth 2.0 consent using Google Identity Services (GIS) with drive.file scope.
 * If the user already granted access, Google usually returns a fresh token without a consent screen.
 */
export function signInWithGoogle() {
  return new Promise((resolve, reject) => {
    const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
    if (!clientId) {
      reject(new Error('Google Cloud Client ID not configured in .env yet.'));
      return;
    }
    if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) {
      reject(new Error('Google Identity script not loaded (are you offline?).'));
      return;
    }

    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      hint: cachedUser?.email || undefined,
      callback: async (resp) => {
        if (resp.error) {
          reject(new Error(resp.error_description || resp.error));
          return;
        }
        cachedToken = resp.access_token;
        tokenExpiresAt = Date.now() + (Number(resp.expires_in) || 3500) * 1000;

        let user = { name: 'Google Collector', email: '', picture: '' };
        try {
          const profileRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${cachedToken}` }
          });
          const profile = profileRes.ok ? await profileRes.json() : {};
          user = {
            name: profile.name || 'Google Collector',
            email: profile.email || '',
            picture: profile.picture || ''
          };
        } catch {
          // keep fallback user
        }
        cachedUser = user;
        persistSession();
        resolve({ accessToken: cachedToken, user });
      },
      error_callback: (err) => {
        reject(new Error(err?.message || 'Google sign-in was closed.'));
      }
    });

    tokenClient.requestAccessToken({ prompt: '' });
  });
}
