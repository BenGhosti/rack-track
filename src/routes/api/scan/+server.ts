import { json } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { findItemsForScan } from '$lib/server/items';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ url, locals }) => {
	const code = (url.searchParams.get('code') ?? '').trim();
	if (!code) return json({ error: 'Missing code.' }, { status: 400 });
	if (code.length > 500) return json({ error: 'Code is too long.' }, { status: 400 });
	const result = findItemsForScan(getDb(), code, locals.config.publicOrigin);
	return json(result);
};
