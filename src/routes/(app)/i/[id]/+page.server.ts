import { error, redirect } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { getItemSummary } from '$lib/server/items';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params }) => {
	const item = getItemSummary(getDb(), params.id);
	if (!item) error(404, 'Item not found.');
	redirect(303, `/items/${item.id}`);
};
