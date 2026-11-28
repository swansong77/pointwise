import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { apiFetch, json } from '@/lib/api';

/** Passkeys work only on a secure page (https, or localhost) in a browser that supports them. */
export function passkeysSupported(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext === true && typeof window.PublicKeyCredential === 'function';
}

/** The browser said no: the person closed the prompt or no passkey for this server was chosen. */
export function isCancel(e: unknown): boolean {
  return e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'AbortError');
}

/** Asks the browser for a passkey for this server. Returns what NextAuth's credentials sign-in needs. */
export async function passkeyAssertion(): Promise<{ passkeyChallengeId: string; passkeyResponse: string }> {
  const { challengeId, options } = await apiFetch<{ challengeId: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }>('/auth/passkey/options', {
    method: 'POST',
  });
  const response = await startAuthentication({ optionsJSON: options });
  return { passkeyChallengeId: challengeId, passkeyResponse: JSON.stringify(response) };
}

/** Makes a new passkey for the signed-in account (the browser asks for a fingerprint, face or PIN) and saves it. */
export async function addPasskey(token: string, name?: string): Promise<void> {
  const { challengeId, options } = await apiFetch<{ challengeId: string; options: Parameters<typeof startRegistration>[0]['optionsJSON'] }>('/me/passkeys/options', {
    method: 'POST',
    token,
  });
  const response = await startRegistration({ optionsJSON: options });
  await apiFetch('/me/passkeys', { method: 'POST', token, ...json({ challengeId, response, name }) });
}
