import { json } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { isLoopbackAddress } from '$lib/server/proxy';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ locals }) => {
	if (!isLoopbackAddress(locals.peerIp)) {
		return new Response('Not found', { status: 404 });
	}
	try {
		getDb().prepare('SELECT 1 AS ok').get();
		return json({ status: 'ok' });
	} catch {
		return json({ status: 'error' }, { status: 503 });
	}
};
