import { Readable } from 'node:stream';
import { json } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import {
	buildCsv,
	buildExportPayload,
	buildZipArchive,
	exportFilename,
	exportFiltersFromUrl
} from '$lib/server/export';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ url, locals }) => {
	const format = url.searchParams.get('format') ?? 'json';
	const db = getDb();

	if (format === 'csv') {
		const csv = buildCsv(db, exportFiltersFromUrl(url));
		return new Response(csv, {
			headers: {
				'Content-Type': 'text/csv; charset=utf-8',
				'Content-Disposition': `attachment; filename="${exportFilename('csv')}"`,
				'Cache-Control': 'no-store'
			}
		});
	}

	if (format === 'json') {
		const payload = buildExportPayload(db);
		return new Response(JSON.stringify(payload, null, 2), {
			headers: {
				'Content-Type': 'application/json; charset=utf-8',
				'Content-Disposition': `attachment; filename="${exportFilename('json')}"`,
				'Cache-Control': 'no-store'
			}
		});
	}

	if (format === 'zip') {
		const { stream, filename } = buildZipArchive(db, locals.config);
		const body = Readable.toWeb(stream as unknown as Readable) as unknown as BodyInit;
		return new Response(body, {
			headers: {
				'Content-Type': 'application/zip',
				'Content-Disposition': `attachment; filename="${filename}"`,
				'Cache-Control': 'no-store'
			}
		});
	}

	return json({ error: 'Unsupported export format. Use csv, json or zip.' }, { status: 400 });
};
