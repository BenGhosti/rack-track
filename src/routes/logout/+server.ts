import { redirect } from '@sveltejs/kit';
import { revokeSessionByToken } from '$lib/server/auth';
import { getDb } from '$lib/server/db';
import { logEvent } from '$lib/server/log';
import { authCookieNames, clearSessionCookie } from '$lib/server/session-cookies';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ locals, cookies, request }) => {
	const config = locals.config;
	const token = cookies.get(authCookieNames(config).session);
	revokeSessionByToken(getDb(), token);
	clearSessionCookie(cookies, config);
	logEvent('auth.logout', {
		username: locals.user?.username ?? null,
		ip: locals.clientIp
	});
	redirect(303, '/login');
	void request;
};
