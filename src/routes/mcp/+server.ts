import { authenticateApiKey } from '$lib/server/api-keys';
import { getDb } from '$lib/server/db';
import { logEvent } from '$lib/server/log';
import { rackTrackMcpHandler } from '$lib/server/mcp';
import type { RequestHandler } from './$types';

function unauthorized(): Response {
	return new Response(
		JSON.stringify({
			jsonrpc: '2.0',
			id: null,
			error: {
				code: -32001,
				message: 'Unauthorized: provide a valid RackTrack API key as "Authorization: Bearer rtk_..." header.'
			}
		}),
		{
			status: 401,
			headers: {
				'Content-Type': 'application/json; charset=utf-8',
				'WWW-Authenticate': 'Bearer realm="RackTrack MCP"'
			}
		}
	);
}

function bearerToken(header: string | null): string | null {
	if (!header) return null;
	const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
	return match ? match[1] : null;
}

export const POST: RequestHandler = async ({ request, locals }) => {
	const token = bearerToken(request.headers.get('authorization'));
	if (!token) {
		logEvent('mcp.auth.failed', { ip: locals.clientIp, reason: 'missing-token' });
		return unauthorized();
	}

	const key = authenticateApiKey(getDb(), token, locals.clientIp);
	if (!key) {
		logEvent('mcp.auth.failed', { ip: locals.clientIp, reason: 'invalid-token' });
		return unauthorized();
	}

	try {
		return await rackTrackMcpHandler.fetch(request, {
			authInfo: {
				token,
				clientId: key.id,
				scopes: ['inventory:read', 'inventory:write']
			}
		});
	} catch (error) {
		logEvent('mcp.request.failed', {
			ip: locals.clientIp,
			keyId: key.id,
			error: error instanceof Error ? error.message : String(error)
		});
		return new Response(
			JSON.stringify({
				jsonrpc: '2.0',
				id: null,
				error: { code: -32603, message: 'Internal MCP server error.' }
			}),
			{ status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
		);
	}
};

function methodNotAllowed(): Response {
	return new Response(
		JSON.stringify({
			jsonrpc: '2.0',
			id: null,
			error: { code: -32600, message: 'Method not allowed. Use POST /mcp.' }
		}),
		{
			status: 405,
			headers: {
				'Content-Type': 'application/json; charset=utf-8',
				Allow: 'POST'
			}
		}
	);
}

export const GET: RequestHandler = () => methodNotAllowed();
export const DELETE: RequestHandler = () => methodNotAllowed();
