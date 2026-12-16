import { listCategories } from '$lib/server/categories';
import { getDb } from '$lib/server/db';
import { listItems, parseItemFilters } from '$lib/server/items';
import { buildLocationPaths, listLocations } from '$lib/server/locations';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url }) => {
	const db = getDb();
	const filters = parseItemFilters(url.searchParams);
	const result = listItems(db, filters);
	const categories = listCategories(db).map((category) => ({
		id: category.id,
		name: category.name
	}));
	const locationPaths = buildLocationPaths(listLocations(db));
	const locations = [...locationPaths.entries()]
		.map(([id, label]) => ({ id, label }))
		.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
	return {
		filters: { ...filters, page: result.page },
		result,
		categories,
		locations
	};
};
