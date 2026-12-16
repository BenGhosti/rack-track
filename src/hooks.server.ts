import { building } from '$app/environment';
import type { Handle } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { isSetupComplete, validateSession } from '$lib/server/auth';
import { bootstrapServer } from '$lib/server/bootstrap';
import { getConfig } from '$lib/server/config';
import { getDb } from '$lib/server/db';
import {
	isTrustedHttps,
	resolveClientIp,
	type ClientIpHeader
} from '$lib/server/proxy';
import {
	applySecurityHeaders,
	hasValidOrigin,
	INTERNAL_PEER_HEADER,
	isAllowedHost
} from '$lib/server/security';
import {
	authCookieNames,
	clearSessionCookie,
	SESSION_MAX_AGE_SEC,
	setSessionCookie
} from '$lib/server/session-cookies';

if (!building) {
	bootstrapServer();
}

const PUBLIC_STATIC_PREFIXES = ['/_app/', '/icons/'];
const PUBLIC_STATIC_FILES = new Set([
	'/manifest.webmanifest',
	'/robots.txt',
	'/sw.js',
	'/favicon.ico',
	'/offline'
]);

function isPublicStatic(pathname: string): boolean {
	return (
		PUBLIC_STATIC_FILES.has(pathname) ||
		PUBLIC_STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))
	);
}

function isApiPath(pathname: string): boolean {
	return pathname.startsWith('/api/');
}

function plainResponse(
	status: number,
	body: string,
	headers: Record<string, string> = {}
): Response {
	return new Response(body, {
		status,
		headers: { 'content-type': 'text/plain; charset=utf-8', ...headers }
	});
}

function jsonError(status: number, error: string): Response {
	return new Response(JSON.stringify({ error }), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8' }
	});
}

export const handle: Handle = async ({ event, resolve }) => {
	// Prerendering at build time runs without runtime env/secrets.
	if (building) return resolve(event);

	const config = getConfig();
	const { pathname, search } = event.url;
	const request = event.request;
	const isMcpEndpoint = pathname === '/mcp';

	// The custom server.mjs wrapper strips this header from incoming requests and
	// replaces it with the real socket peer address. Require the wrapper in production
	// so the peer IP can never be spoofed by pointing a proxy directly at build/handler.js.
	const runningViaWrapper = process.env.RACKTRACK_SERVER_WRAPPER === '1';
	let peerIp: string;
	if (config.production) {
		if (!runningViaWrapper) {
			const message = 'RackTrack must be started via server.mjs (npm start).';
			return applySecurityHeaders(plainResponse(500, message));
		}
		peerIp = request.headers.get(INTERNAL_PEER_HEADER) ?? '';
	} else {
		peerIp = event.getClientAddress();
	}

	event.locals.config = config;
	event.locals.peerIp = peerIp;
	event.locals.clientIp = resolveClientIp(
		peerIp,
		request.headers,
		config.trustedProxies,
		config.clientIpHeader as ClientIpHeader
	);
	event.locals.isHttps = config.production
		? isTrustedHttps(peerIp, request.headers, config.trustedProxies)
		: true;
	event.locals.user = null;
	event.locals.sessionId = null;

	// Reject protocol-relative request paths (e.g. //evil.example). Mitigates the enhanced-form
	// open-redirect advisory in SvelteKit 2.x (fixed in SvelteKit 3) as defense in depth.
	if (pathname.startsWith('//')) {
		return applySecurityHeaders(plainResponse(400, 'Bad Request'));
	}

	// Healthcheck: allowed only on loopback (checked in the route handler).
	if (pathname === '/api/health') {
		try {
			const response = await resolve(event);
			return applySecurityHeaders(response);
		} catch (error) {
			console.error('[RackTrack] Healthcheck error:', error);
			return applySecurityHeaders(jsonError(503, 'unavailable'));
		}
	}

	if (isPublicStatic(pathname)) {
		try {
			return applySecurityHeaders(await resolve(event));
		} catch (error) {
			console.error('[RackTrack] Static error:', error);
			return applySecurityHeaders(plainResponse(500, 'Internal Server Error'));
		}
	}

	// Host allowlist (production).
	if (config.production && !isAllowedHost(request.headers.get('host'), config)) {
		return applySecurityHeaders(plainResponse(421, 'Misdirected Request'));
	}

	// HTTPS enforcement: direct HTTP (e.g. http://unraid-ip:3000) is never served.
	if (config.production && !event.locals.isHttps) {
		if (request.method === 'GET' || request.method === 'HEAD') {
			const target = `${config.publicOrigin}${pathname}${search}`;
			return applySecurityHeaders(
				new Response(null, { status: 308, headers: { location: target } })
			);
		}
		return applySecurityHeaders(plainResponse(403, 'HTTPS required'));
	}

	// CSRF / same-origin check for every state-changing cookie-authenticated request.
	// The MCP endpoint authenticates with an API key (Bearer token) and never uses cookies.
	const method = request.method.toUpperCase();
	if (!isMcpEndpoint && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
		if (!hasValidOrigin(request, config.publicOrigin)) {
			return applySecurityHeaders(
				isApiPath(pathname)
					? jsonError(403, 'Invalid origin')
					: plainResponse(403, 'Invalid origin')
			);
		}
	}

	const db = getDb();
	const setupComplete = isSetupComplete(db);
	const names = authCookieNames(config);

	if (!setupComplete) {
		if (pathname === '/setup' || pathname.startsWith('/api/setup/')) {
			// Allowed before setup; individual setup endpoints enforce the setup cookie/token.
		} else if (isMcpEndpoint || isApiPath(pathname)) {
			return applySecurityHeaders(jsonError(403, 'Setup required'));
		} else {
			redirect(303, '/setup');
		}
	} else {
		// Resolve the session (if any) before route gating.
		const sessionToken = event.cookies.get(names.session);
		const validated = validateSession(db, sessionToken);
		if (validated) {
			event.locals.user = validated.user;
			event.locals.sessionId = validated.sessionId;
			if (validated.renewed) {
				const remaining = Math.floor((Date.parse(validated.expiresAt) - Date.now()) / 1000);
				setSessionCookie(
					event.cookies,
					config,
					sessionToken!,
					Math.min(SESSION_MAX_AGE_SEC, Math.max(60, remaining))
				);
			}
		} else if (sessionToken) {
			clearSessionCookie(event.cookies, config);
		}

		// /mcp authenticates via API key in its own route handler and never uses the admin session.
		if (!isMcpEndpoint) {
			if (pathname === '/setup' || pathname.startsWith('/setup/')) {
				redirect(303, event.locals.user ? '/' : '/login');
			}
			if (pathname.startsWith('/api/setup/')) {
				return applySecurityHeaders(jsonError(404, 'Not found'));
			}

			const isLoginRoute = pathname === '/login' || pathname.startsWith('/login/');
			if (isLoginRoute) {
				if (event.locals.user) {
					redirect(303, '/');
				}
			} else if (!event.locals.user) {
				if (isApiPath(pathname)) {
					return applySecurityHeaders(jsonError(401, 'Unauthorized'));
				}
				const next = encodeURIComponent(`${pathname}${search}`);
				redirect(303, `/login?next=${next}`);
			}
		}
	}

	const theme = event.cookies.get('racktrack_theme') === 'light' ? 'light' : 'dark';

	let response: Response;
	try {
		response = await resolve(event, {
			transformPageChunk: ({ html }) =>
				html.replace('<html lang="en">', `<html lang="en" data-theme="${theme}">`)
		});
	} catch (error) {
		// Re-throw SvelteKit redirects / HTTP errors so they keep working.
		if (
			typeof error === 'object' &&
			error !== null &&
			'direct' in error &&
			(error as { direct?: boolean }).direct === true
		) {
			throw error;
		}
		if (error instanceof Error && (error.name === 'Redirect' || error.name === 'HttpError')) {
			throw error;
		}
		console.error('[RackTrack] Unhandled request error:', error);
		return applySecurityHeaders(plainResponse(500, 'Internal Server Error'));
	}

	return applySecurityHeaders(response);
};
