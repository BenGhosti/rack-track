import fs from 'node:fs/promises';
import { getChatImageRecord } from '$lib/server/chat';
import { chatImageFilePath } from '$lib/server/chat-images';
import { getDb } from '$lib/server/db';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, request, locals }) => {
	const record = getChatImageRecord(getDb(), params.id);
	if (!record) return new Response('Not found', { status: 404 });

	const filePath = chatImageFilePath(locals.config, record.conversationId, record.id);
	const etag = `"${record.id}"`;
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
