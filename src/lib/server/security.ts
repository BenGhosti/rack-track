import type { AppConfig } from './config';

/** Internal, non-user-facing header set by server.mjs (null-byte-free ASCII). */
export const INTERNAL_PEER_HEADER = 'x-racktrack-peer';

export function applySecurityHeaders(response: Response): Response {
	const headers = response.headers;
	const setIfMissing = (name: string, value: string): void => {
		if (!headers.has(name)) headers.set(name, value);
	};
	setIfMissing('X-Content-Type-Options', 'nosniff');
	setIfMissing('Referrer-Policy', 'same-origin');
	setIfMissing(
		'Permissions-Policy',
		'camera=(self), microphone=(), geolocation=(), payment=(), usb=()'
	);
	setIfMissing('Cross-Origin-Opener-Policy', 'same-origin');
	setIfMissing('X-Frame-Options', 'DENY');
	setIfMissing('X-Robots-Tag', 'noindex, nofollow');
	setIfMissing('Cache-Control', 'no-store');
	return response;
}

/** Verify Origin (or fallback Referer) for state-changing same-origin requests. */
export function hasValidOrigin(request: Request, publicOrigin: string): boolean {
	const origin = request.headers.get('origin');
	if (origin !== null) return origin === publicOrigin;
	const referer = request.headers.get('referer');
	if (!referer) return false;
	try {
		return new URL(referer).origin === publicOrigin;
	} catch {
		return false;
	}
}

/** In production only the public host from PUBLIC_ORIGIN is accepted. */
export function isAllowedHost(hostHeader: string | null, config: AppConfig): boolean {
	if (!hostHeader) return false;
	const host = hostHeader.trim().toLowerCase();
	const url = new URL(config.publicOrigin);
	if (host === url.host.toLowerCase()) return true;
	if (url.port === '') {
		const defaultPort = url.protocol === 'https:' ? '443' : '80';
		const hostname = url.hostname.toLowerCase();
		return host === hostname || host === `${hostname}:${defaultPort}`;
	}
	return false;
}
