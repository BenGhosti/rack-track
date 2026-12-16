import QRCode from 'qrcode';
import { getDb } from '$lib/server/db';
import { getItemsByIds } from '$lib/server/items';
import { labelUrl, normalizeItemIdInput } from '$lib/scan-utils';
import type { PageServerLoad } from './$types';

const LABELS_PER_SHEET = 24;
const MAX_LABELS = 240;

export interface LabelCell {
	id: string;
	name: string;
	displayId: string;
	qrDataUrl: string;
}

export const load: PageServerLoad = async ({ url, locals }) => {
	const db = getDb();
	const rawIds = url.searchParams
		.getAll('ids')
		.flatMap((value) => value.split(','))
		.map((id) => normalizeItemIdInput(id))
		.filter(Boolean);
	const uniqueIds = [...new Set(rawIds)].slice(0, MAX_LABELS);
	const items = getItemsByIds(db, uniqueIds);

	const offsetRaw = Number(url.searchParams.get('offset') ?? '0');
	const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 && offsetRaw < LABELS_PER_SHEET ? offsetRaw : 0;

	const cells: Array<LabelCell | null> = Array.from({ length: offset }, () => null);
	for (const item of items) {
		const qrDataUrl = await QRCode.toDataURL(labelUrl(locals.config.publicOrigin, item.id), {
			errorCorrectionLevel: 'M',
			margin: 1,
			width: 256,
			color: { dark: '#000000', light: '#ffffff' }
		});
		cells.push({
			id: item.id,
			name: item.name,
			displayId: item.id,
			qrDataUrl
		});
	}

	const remainder = cells.length % LABELS_PER_SHEET;
	if (cells.length > 0 && remainder !== 0) {
		for (let i = 0; i < LABELS_PER_SHEET - remainder; i++) cells.push(null);
	}

	const sheets: Array<Array<LabelCell | null>> = [];
	for (let i = 0; i < cells.length; i += LABELS_PER_SHEET) {
		sheets.push(cells.slice(i, i + LABELS_PER_SHEET));
	}

	return {
		sheets,
		offset,
		selectedIds: items.map((item) => item.id),
		labelCount: items.length
	};
};
