import { fail, redirect } from '@sveltejs/kit';
import { getDb } from '$lib/server/db';
import { UserError } from '$lib/server/errors';
import {
	buildLocationForest,
	buildLocationPaths,
	createLocation,
	deleteLocation,
	getDescendantIds,
	getLocationUsageCounts,
	listLocations,
	updateLocation,
	type LocationNode
} from '$lib/server/locations';
import { firstIssue, locationNameSchema } from '$lib/server/validation';
import type { Actions, PageServerLoad } from './$types';

export interface LocationRow {
	id: string;
	name: string;
	path: string;
	depth: number;
	parentId: string | null;
	usageCount: number;
	storageCount: number;
	childCount: number;
	allowedParents: Array<{ id: string; label: string }>;
}

export const load: PageServerLoad = ({ url }) => {
	const db = getDb();
	const locations = listLocations(db);
	const paths = buildLocationPaths(locations);
	const forest = buildLocationForest(locations, getLocationUsageCounts(db));

	const parentOptions = locations
		.map((location) => ({ id: location.id, label: paths.get(location.id) ?? location.name }))
		.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));

	const rows: LocationRow[] = [];
	const walk = (nodes: LocationNode[], depth: number): void => {
		for (const node of nodes) {
			const subtree = new Set(getDescendantIds(locations, node.id));
			rows.push({
				id: node.id,
				name: node.name,
				path: node.path,
				depth,
				parentId: node.parentId,
				usageCount: node.usageCount,
				storageCount: node.storageCount,
				childCount: node.children.length,
				allowedParents: parentOptions.filter((option) => !subtree.has(option.id))
			});
			walk(node.children, depth + 1);
		}
	};
	walk(forest, 0);

	let notice = '';
	if (url.searchParams.get('created')) notice = 'Location created.';
	else if (url.searchParams.get('updated')) notice = 'Location updated.';
	else if (url.searchParams.get('deleted')) notice = 'Location deleted.';

	return { rows, parentOptions, notice };
};

function getParentId(formData: FormData): string | null {
	const value = formData.get('parentId');
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed === '' ? null : trimmed;
}

export const actions: Actions = {
	create: async ({ request }) => {
		const formData = await request.formData();
		const rawName = String(formData.get('name') ?? '');
		const parentId = getParentId(formData);
		const values = { name: rawName, parentId: parentId ?? '' };
		try {
			const parsedName = locationNameSchema.safeParse(rawName);
			if (!parsedName.success) return fail(400, { action: 'create', error: firstIssue(parsedName.error), values });
			createLocation(getDb(), parsedName.data, parentId);
		} catch (error) {
			if (error instanceof UserError) return fail(400, { action: 'create', error: error.message, values });
			throw error;
		}
		redirect(303, '/locations?created=1');
	},

	update: async ({ request }) => {
		const formData = await request.formData();
		const id = String(formData.get('id') ?? '');
		const rawName = String(formData.get('name') ?? '');
		const parentId = getParentId(formData);
		const values = { name: rawName, parentId: parentId ?? '' };
		try {
			const parsedName = locationNameSchema.safeParse(rawName);
			if (!parsedName.success) {
				return fail(400, { action: 'update', editId: id, error: firstIssue(parsedName.error), values });
			}
			updateLocation(getDb(), id, parsedName.data, parentId);
		} catch (error) {
			if (error instanceof UserError) {
				return fail(400, { action: 'update', editId: id, error: error.message, values });
			}
			throw error;
		}
		redirect(303, '/locations?updated=1');
	},

	delete: async ({ request }) => {
		const formData = await request.formData();
		const id = String(formData.get('id') ?? '');
		try {
			deleteLocation(getDb(), id);
		} catch (error) {
			if (error instanceof UserError) return fail(400, { action: 'delete', error: error.message });
			throw error;
		}
		redirect(303, '/locations?deleted=1');
	}
};
