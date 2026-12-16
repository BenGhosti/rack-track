import { error, fail, redirect } from '@sveltejs/kit';
import { MAX_IMAGE_BYTES } from '$lib/constants';
import { getDb } from '$lib/server/db';
import { UserError } from '$lib/server/errors';
import {
	deleteItemImage,
	removeImageFiles,
	saveItemImage,
	setCoverImage
} from '$lib/server/images';
import { deleteItem, getItemDetail } from '$lib/server/items';
import { logEvent } from '$lib/server/log';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params, url }) => {
	const item = getItemDetail(getDb(), params.id);
	if (!item) error(404, 'Item not found.');
	let notice = '';
	if (url.searchParams.get('created')) notice = 'Item created.';
	else if (url.searchParams.get('saved')) notice = 'Changes saved.';
	else if (url.searchParams.get('uploaded')) notice = 'Photo uploaded.';
	return {
		item,
		notice,
		photoError: (url.searchParams.get('photoError') ?? '').slice(0, 300)
	};
};

export const actions: Actions = {
	delete: async ({ params, locals }) => {
		const db = getDb();
		try {
			const { imageIds } = deleteItem(db, params.id);
			removeImageFiles(locals.config, params.id, imageIds);
		} catch (err) {
			if (err instanceof UserError) return fail(400, { error: err.message });
			throw err;
		}
		logEvent('item.deleted', { id: params.id, username: locals.user?.username ?? null });
		redirect(303, '/items');
	},

	upload: async ({ request, params, locals }) => {
		const db = getDb();
		const item = getItemDetail(db, params.id);
		if (!item) error(404, 'Item not found.');
		const formData = await request.formData();
		const files = formData
			.getAll('photos')
			.filter((entry): entry is File => entry instanceof File && entry.size > 0);
		if (files.length === 0) return fail(400, { error: 'Choose at least one photo to upload.' });

		let uploadError = '';
		for (const file of files) {
			if (file.size > MAX_IMAGE_BYTES) {
				uploadError = 'A photo was too large. Maximum size is 12 MB per photo.';
				break;
			}
			try {
				const buffer = Buffer.from(await file.arrayBuffer());
				await saveItemImage(db, locals.config, params.id, buffer);
			} catch (err) {
				if (err instanceof UserError) {
					uploadError = err.message;
					break;
				}
				throw err;
			}
		}
		if (uploadError) {
			redirect(303, `/items/${params.id}?photoError=${encodeURIComponent(uploadError)}`);
		}
		redirect(303, `/items/${params.id}?uploaded=1`);
	},

	deleteImage: async ({ request, params, locals }) => {
		const formData = await request.formData();
		const imageId = String(formData.get('imageId') ?? '');
		try {
			deleteItemImage(getDb(), locals.config, params.id, imageId);
		} catch (err) {
			if (err instanceof UserError) return fail(400, { error: err.message });
			throw err;
		}
		redirect(303, `/items/${params.id}`);
	},

	setCover: async ({ request, params }) => {
		const formData = await request.formData();
		const imageId = String(formData.get('imageId') ?? '');
		try {
			setCoverImage(getDb(), params.id, imageId);
		} catch (err) {
			if (err instanceof UserError) return fail(400, { error: err.message });
			throw err;
		}
		redirect(303, `/items/${params.id}`);
	}
};
