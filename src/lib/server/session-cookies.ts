import type { Cookies } from '@sveltejs/kit';
import type { AppConfig } from './config';

export const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;
export const SESSION_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;
export const CHALLENGE_MAX_AGE_SEC = 5 * 60;
export const SETUP_MAX_AGE_SEC = 15 * 60;

export interface AuthCookieNames {
	session: string;
	challenge: string;
	setup: string;
}

export function authCookieNames(config: AppConfig): AuthCookieNames {
	return {
		session: `${config.cookiePrefix}racktrack_session`,
		challenge: `${config.cookiePrefix}racktrack_challenge`,
		setup: 'racktrack_setup'
	};
}

function baseOptions(config: AppConfig) {
	return {
		path: '/',
		httpOnly: true,
		secure: config.secureCookies,
		sameSite: 'lax' as const
	};
}

export function setSessionCookie(
	cookies: Cookies,
	config: AppConfig,
	token: string,
	maxAgeSec: number = SESSION_MAX_AGE_SEC
): void {
	cookies.set(authCookieNames(config).session, token, {
		...baseOptions(config),
		maxAge: Math.max(1, Math.floor(maxAgeSec))
	});
}

export function clearSessionCookie(cookies: Cookies, config: AppConfig): void {
	cookies.delete(authCookieNames(config).session, baseOptions(config));
}

export function setChallengeCookie(cookies: Cookies, config: AppConfig, token: string): void {
	cookies.set(authCookieNames(config).challenge, token, {
		...baseOptions(config),
		maxAge: CHALLENGE_MAX_AGE_SEC
	});
}

export function clearChallengeCookie(cookies: Cookies, config: AppConfig): void {
	cookies.delete(authCookieNames(config).challenge, baseOptions(config));
}

export function setSetupCookie(cookies: Cookies, config: AppConfig, token: string): void {
	cookies.set(authCookieNames(config).setup, token, {
		...baseOptions(config),
		maxAge: SETUP_MAX_AGE_SEC
	});
}

export function clearSetupCookie(cookies: Cookies, config: AppConfig): void {
	cookies.delete(authCookieNames(config).setup, baseOptions(config));
}
