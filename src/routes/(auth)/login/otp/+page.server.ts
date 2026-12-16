import { fail, redirect } from '@sveltejs/kit';
import {
	consumeChallenge,
	createSession,
	getAuthChallenge,
	getUserById,
	recordChallengeFailure,
	verifyUserRecoveryCode,
	verifyUserTotp
} from '$lib/server/auth';
import { getDb } from '$lib/server/db';
import { logEvent } from '$lib/server/log';
import {
	checkRateLimit,
	clearRateLimit,
	RATE_LIMIT_RULES,
	rateLimitKey,
	recordRateLimitFailure
} from '$lib/server/rate-limit';
import {
	authCookieNames,
	clearChallengeCookie,
	setSessionCookie
} from '$lib/server/session-cookies';
import { safeRedirect } from '$lib/scan-utils';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ cookies, url, locals }) => {
	const db = getDb();
	const config = locals.config;
	const next = safeRedirect(url.searchParams.get('next'), '/');
	const challenge = getAuthChallenge(db, cookies.get(authCookieNames(config).challenge));
	if (!challenge) {
		clearChallengeCookie(cookies, config);
		redirect(303, `/login?notice=expired&next=${encodeURIComponent(next)}`);
	}
	return { next };
};

export const actions: Actions = {
	default: async ({ request, locals, cookies }) => {
		const form = await request.formData();
		const method = String(form.get('method') ?? 'totp') === 'recovery' ? 'recovery' : 'totp';
		const next = safeRedirect(String(form.get('next') ?? '/'), '/');
		const db = getDb();
		const config = locals.config;
		const names = authCookieNames(config);

		const key = rateLimitKey('otp', locals.clientIp);
		const limit = checkRateLimit(db, key);
		if (limit.blocked) {
			return fail(429, {
				error: `Too many attempts. Try again in ${limit.retryAfterSec} seconds.`,
				method
			});
		}

		const challenge = getAuthChallenge(db, cookies.get(names.challenge));
		if (!challenge) {
			clearChallengeCookie(cookies, config);
			redirect(303, `/login?notice=expired&next=${encodeURIComponent(next)}`);
		}
		const user = getUserById(db, challenge.userId);
		if (!user) {
			clearChallengeCookie(cookies, config);
			redirect(303, `/login?notice=expired&next=${encodeURIComponent(next)}`);
		}

		const failAttempt = (error: string) => {
			recordRateLimitFailure(db, key, RATE_LIMIT_RULES.otp);
			recordChallengeFailure(db, challenge.id);
			return fail(400, { error, method });
		};

		if (method === 'recovery') {
			const recoveryCode = String(form.get('recoveryCode') ?? '');
			const ok = await verifyUserRecoveryCode(db, user.id, recoveryCode);
			if (!ok) {
				logEvent('auth.recovery.failed', { ip: locals.clientIp });
				return failAttempt('Invalid recovery code.');
			}
		} else {
			const code = String(form.get('code') ?? '');
			const result = verifyUserTotp(db, user, code);
			if (!result.ok) {
				logEvent('auth.totp.failed', { ip: locals.clientIp, reason: result.reason ?? 'invalid' });
				return failAttempt(
					result.reason === 'replay'
						? 'This code was already used. Wait for the next code or use a recovery code.'
						: 'Invalid authentication code.'
				);
			}
		}

		consumeChallenge(db, challenge.id);
		clearChallengeCookie(cookies, config);
		clearRateLimit(db, rateLimitKey('login', locals.clientIp));
		clearRateLimit(db, key);
		const session = createSession(
			db,
			user.id,
			locals.clientIp,
			request.headers.get('user-agent') ?? ''
		);
		setSessionCookie(cookies, config, session.token);
		logEvent('auth.login.success', {
			username: user.username,
			ip: locals.clientIp,
			method
		});
		redirect(303, next);
	}
};
