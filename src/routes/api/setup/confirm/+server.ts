import { json } from '@sveltejs/kit';
import { createSession, toAuthUser } from '$lib/server/auth';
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
	clearSetupCookie,
	setSessionCookie
} from '$lib/server/session-cookies';
import { completeSetup, getSetupSession } from '$lib/server/setup';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, locals, cookies }) => {
	const config = locals.config;
	const db = getDb();
	const key = rateLimitKey('setup', locals.clientIp);
	const limit = checkRateLimit(db, key);
	if (limit.blocked) {
		return json(
			{ error: `Too many attempts. Try again in ${limit.retryAfterSec} seconds.` },
			{ status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } }
		);
	}

	const names = authCookieNames(config);
	const setupToken = cookies.get(names.setup);
	const session = getSetupSession(db, setupToken);
	if (!session || session.stage !== 'totp') {
		return json(
			{ error: 'Setup session expired. Please start again with the setup token.' },
			{ status: 400 }
		);
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid request.' }, { status: 400 });
	}
	const code =
		typeof body === 'object' && body !== null && 'code' in body
			? String((body as { code?: unknown }).code ?? '')
			: '';

	const result = await completeSetup(db, config, session.id, code);
	if (!result.ok) {
		if (result.error === 'already-complete') {
			return json({ error: 'Setup is already complete. Please sign in.' }, { status: 409 });
		}
		recordRateLimitFailure(db, key, RATE_LIMIT_RULES.setup);
		logEvent('setup.confirm.failed', { ip: locals.clientIp });
		return json(
			{ error: 'Invalid code. Check your authenticator app and try again.' },
			{ status: 400 }
		);
	}

	clearRateLimit(db, key);
	clearSetupCookie(cookies, config);
	const sessionCreated = createSession(
		db,
		result.user.id,
		locals.clientIp,
		request.headers.get('user-agent') ?? ''
	);
	setSessionCookie(cookies, config, sessionCreated.token);
	logEvent('auth.login.success', {
		username: toAuthUser(result.user).username,
		ip: locals.clientIp,
		method: 'setup'
	});
	return json({ ok: true, recoveryCodes: result.recoveryCodes });
};
