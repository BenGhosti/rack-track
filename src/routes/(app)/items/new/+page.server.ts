import { fail, redirect } from '@sveltejs/kit';
import { MAX_IMAGES_PER_ITEM, MAX_IMAGE_BYTES } from '$lib/constants';
import { getDb } from '$lib/server/db';
import { UserError } from '$lib/server/errors';
import { saveItemImage } from '$lib/server/images';
import { createItem, getItemOptions, getItemSummary } from '$lib/server/items';
import { extractItemRaw, parseItemFormData } from '$lib/server/validation';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url }) => {
	const db = getDb();
	const requestedParent = (url.searchParams.get('parent') ?? '').trim();
	const parent = requestedParent ? getItemSummary(db, requestedParent) : null;
	return {
		options: getItemOptions(db),
		barcode: (url.searchParams.get('barcode') ?? '').trim().slice(0, 200),
		parentItemId: parent?.id ?? ''
	};
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const formData = await request.formData();
		const raw = extractItemRaw(formData);
		const db = getDb();

		let input;
		try {
			input = parseItemFormData(formData);
		} catch (error) {
			if (error instanceof UserError) return fail(400, { error: error.message, values: raw });
			throw error;
		}

		let itemId: string;
		try {
			itemId = createItem(db, input);
		} catch (error) {
			if (error instanceof UserError) return fail(400, { error: error.message, values: raw });
			throw error;
		}

		const files = formData
			.getAll('photos')
			.filter((entry): entry is File => entry instanceof File && entry.size > 0);
		let photoError = '';
		if (files.length > MAX_IMAGES_PER_ITEM) {
			photoError = `Only the first ${MAX_IMAGES_PER_ITEM} photos were uploaded.`;
		}
		for (const file of files.slice(0, MAX_IMAGES_PER_ITEM)) {
			if (file.size > MAX_IMAGE_BYTES) {
				photoError = 'A photo was too large. Maximum size is 12 MB per photo.';
				break;
			}
			try {
				const buffer = Buffer.from(await file.arrayBuffer());
				await saveItemImage(db, locals.config, itemId, buffer);
			} catch (error) {
				if (error instanceof UserError) {
					photoError = error.message;
					break;
				}
				throw error;
			}
		}

		if (photoError) {
			redirect(303, `/items/${itemId}?photoError=${encodeURIComponent(photoError)}`);
		}
		redirect(303, `/items/${itemId}?created=1`);
	}
};
