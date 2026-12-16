import fs from 'node:fs/promises';
import { getDb } from '$lib/server/db';
import { getImageRecord, imageFilePath } from '$lib/server/images';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, url, request, locals }) => {
	const record = getImageRecord(getDb(), params.id);
	if (!record) return new Response('Not found', { status: 404 });

	const variant = url.searchParams.get('variant') === 'full' ? 'full' : 'thumb';
	const filePath = imageFilePath(locals.config, record.itemId, record.id, variant);
	const etag = `"${record.id}-${variant}"`;
	const baseHeaders = {
		'Cache-Control': 'private, max-age=86400',
		ETag: etag
	};

	if (request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers: baseHeaders });
	}

	let data: Buffer;
	try {
		data = await fs.readFile(filePath);
	} catch {
		return new Response('Not found', { status: 404 });
	}

	return new Response(new Uint8Array(data), {
		status: 200,
		headers: {
			...baseHeaders,
			'Content-Type': 'image/webp',
			'Content-Length': String(data.length),
			'Content-Disposition': 'inline'
		}
	});
};
