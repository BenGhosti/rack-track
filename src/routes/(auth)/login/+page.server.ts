import { fail, redirect } from '@sveltejs/kit';
import { createAuthChallenge, verifyPasswordStep } from '$lib/server/auth';
import { getDb } from '$lib/server/db';
import { logEvent } from '$lib/server/log';
import {
	checkRateLimit,
	clearRateLimit,
	RATE_LIMIT_RULES,
	rateLimitKey,
	recordRateLimitFailure
} from '$lib/server/rate-limit';
import { setChallengeCookie } from '$lib/server/session-cookies';
import { safeRedirect } from '$lib/scan-utils';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url }) => {
	return {
		next: safeRedirect(url.searchParams.get('next'), '/'),
		notice:
			url.searchParams.get('notice') === 'expired'
				? 'Your sign-in session expired. Please start again.'
				: ''
	};
};

export const actions: Actions = {
	default: async ({ request, locals, cookies }) => {
		const form = await request.formData();
		const username = String(form.get('username') ?? '')
			.trim()
			.slice(0, 64);
		const password = String(form.get('password') ?? '').slice(0, 256);
		const next = safeRedirect(String(form.get('next') ?? '/'), '/');
		if (!username || !password) {
			return fail(400, { error: 'Enter your username and password.', username });
		}

		const db = getDb();
		const key = rateLimitKey('login', locals.clientIp);
		const limit = checkRateLimit(db, key);
		if (limit.blocked) {
			return fail(429, {
				error: `Too many attempts. Try again in ${limit.retryAfterSec} seconds.`,
				username
			});
		}

		const user = await verifyPasswordStep(db, username, password);
		if (!user) {
			recordRateLimitFailure(db, key, RATE_LIMIT_RULES.login);
			logEvent('auth.password.failed', { ip: locals.clientIp });
			return fail(400, { error: 'Invalid username or password.', username });
		}

		clearRateLimit(db, key);
		const challenge = createAuthChallenge(db, user.id);
		setChallengeCookie(cookies, locals.config, challenge.token);
		redirect(303, `/login/otp?next=${encodeURIComponent(next)}`);
	}
};
