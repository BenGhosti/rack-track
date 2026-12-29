import { error, fail, redirect } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { UserError } from '$lib/server/errors';
import { getItemDetail, getItemOptions, updateItem } from '$lib/server/items';
import { extractItemRaw, parseItemFormData } from '$lib/server/validation';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params }) => {
	const db = getDb();
	const item = getItemDetail(db, params.id);
	if (!item) error(404, 'Item not found.');
	return {
		item,
		options: getItemOptions(db, item.id),
		initial: {
			name: item.name,
			quantity: String(item.quantity),
			categoryId: item.categoryId,
			status: item.status,
			usageLocationId: item.usageLocationId ?? '',
			storageLocationId: item.storageLocationId ?? '',
			parentItemId: item.parentItemId ?? '',
			manufacturer: item.manufacturer,
			model: item.model,
			serialNumber: item.serialNumber,
			barcode: item.barcode,
			notes: item.notes
		}
	};
};

export const actions: Actions = {
	default: async ({ request, params }) => {
		const db = getDb();
		const existing = getItemDetail(db, params.id);
		if (!existing) error(404, 'Item not found.');
		const formData = await request.formData();
		const raw = extractItemRaw(formData);
		try {
			const input = parseItemFormData(formData);
			updateItem(db, params.id, input);
		} catch (err) {
			if (err instanceof UserError) return fail(400, { error: err.message, values: raw });
			throw err;
		}
		redirect(303, `/items/${params.id}?saved=1`);
	}
};
