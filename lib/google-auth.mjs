export function googleAuthConfig() {
  const apiKey = process.env.FIREBASE_API_KEY?.trim();
  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (!apiKey || !projectId || !/^[a-z0-9-]+$/.test(projectId)) return null;
  return { apiKey, projectId, authDomain: projectId + '.firebaseapp.com' };
}

export async function verifiedGoogleAccount(idToken, config) {
  if (typeof idToken !== 'string' || idToken.length > 8192) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  } catch {
    return null;
  }
  if (claims?.aud !== config.projectId ||
      claims.iss !== 'https://securetoken.google.com/' + config.projectId ||
      claims.firebase?.sign_in_provider !== 'google.com') return null;

  // Firebase validates the submitted token before returning the account.
  const url = new URL('https://identitytoolkit.googleapis.com/v1/accounts:lookup');
  url.searchParams.set('key', config.apiKey);
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idToken }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return null;
  const { users } = await response.json();
  const account = users?.[0];
  if (!account?.emailVerified || !account.localId || account.localId !== claims.sub || account.disabled) return null;
  const email = account.email?.trim().toLowerCase();
  if (!email || email !== claims.email?.trim().toLowerCase() || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return { email, uid: account.localId };
}
