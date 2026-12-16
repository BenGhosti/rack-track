import { json } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { logEvent } from '$lib/server/log';
import {
	checkRateLimit,
	clearRateLimit,
	RATE_LIMIT_RULES,
	rateLimitKey,
	recordRateLimitFailure
} from '$lib/server/rate-limit';
import { setSetupCookie } from '$lib/server/session-cookies';
import { beginSetupSession, ensureSetupToken, verifySetupToken } from '$lib/server/setup';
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

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid request.' }, { status: 400 });
	}
	const token =
		typeof body === 'object' && body !== null && 'token' in body
			? String((body as { token?: unknown }).token ?? '')
			: '';

	ensureSetupToken(config);
	if (!verifySetupToken(token, config)) {
		recordRateLimitFailure(db, key, RATE_LIMIT_RULES.setup);
		logEvent('setup.token.failed', { ip: locals.clientIp });
		return json({ error: 'Invalid setup token.' }, { status: 400 });
	}

	clearRateLimit(db, key);
	const session = beginSetupSession(db);
	setSetupCookie(cookies, config, session.token);
	return json({ ok: true });
};
