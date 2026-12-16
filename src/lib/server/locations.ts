import { newUuid } from './crypto';
import { getDb, nowIso, type Db } from './db';
import { UserError } from './errors';
import { cleanName, normalizeSearchText } from '../scan-utils';

export interface Location {
	id: string;
	name: string;
	nameNorm: string;
	parentId: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface LocationNode extends Location {
	path: string;
	children: LocationNode[];
	usageCount: number;
	storageCount: number;
	componentCount: number;
}

export interface LocationCounts {
	usage: Map<string, number>;
	storage: Map<string, number>;
}

interface LocationRow {
	id: string;
	name: string;
	name_norm: string;
	parent_id: string | null;
	created_at: string;
	updated_at: string;
}

function mapLocation(row: LocationRow): Location {
	return {
		id: row.id,
		name: row.name,
		nameNorm: row.name_norm,
		parentId: row.parent_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

export function listLocations(db: Db = getDb()): Location[] {
	const rows = db.prepare('SELECT * FROM locations').all() as LocationRow[];
	return rows.map(mapLocation);
}

export function getLocation(db: Db, id: string): Location | null {
	const row = db.prepare('SELECT * FROM locations WHERE id = ?').get(id) as LocationRow | undefined;
	return row ? mapLocation(row) : null;
}

/** Compute full path ("Parent / Child") for every location. */
export function buildLocationPaths(locations: Location[]): Map<string, string> {
	const byId = new Map(locations.map((loc) => [loc.id, loc]));
	const paths = new Map<string, string>();
	for (const loc of locations) {
		const names: string[] = [];
		const seen = new Set<string>();
		let current: Location | undefined = loc;
		while (current && !seen.has(current.id)) {
			seen.add(current.id);
			names.unshift(current.name);
			current = current.parentId ? byId.get(current.parentId) : undefined;
		}
		paths.set(loc.id, names.join(' / '));
	}
	return paths;
}

export function buildLocationForest(locations: Location[], counts?: LocationCounts): LocationNode[] {
	const nodes = new Map<string, LocationNode>();
	const sorted = [...locations].sort(
		(a, b) => a.nameNorm.localeCompare(b.nameNorm) || a.id.localeCompare(b.id)
	);
	for (const loc of sorted) {
		nodes.set(loc.id, {
			...loc,
			path: loc.name,
			children: [],
			usageCount: counts?.usage.get(loc.id) ?? 0,
			storageCount: counts?.storage.get(loc.id) ?? 0,
			componentCount: 0
		});
	}

	const roots: LocationNode[] = [];
	for (const node of nodes.values()) {
		const parent = node.parentId ? nodes.get(node.parentId) : undefined;
		if (parent && parent.id !== node.id) parent.children.push(node);
		else roots.push(node);
	}

	const assigned = new Set<string>();
	const assignPaths = (node: LocationNode, prefix: string): void => {
		if (assigned.has(node.id)) return;
		assigned.add(node.id);
		node.path = prefix ? `${prefix} / ${node.name}` : node.name;
		for (const child of node.children) assignPaths(child, node.path);
	};
	for (const root of roots) assignPaths(root, '');

	// Defensive fallback for malformed cycles: keep them visible as top-level nodes.
	for (const node of nodes.values()) {
		if (!assigned.has(node.id)) {
			node.path = node.name;
			roots.push(node);
			assigned.add(node.id);
		}
	}

	const sortChildren = (list: LocationNode[]): void => {
		list.sort((a, b) => a.nameNorm.localeCompare(b.nameNorm) || a.id.localeCompare(b.id));
		for (const node of list) sortChildren(node.children);
	};
	sortChildren(roots);

	return roots;
}

export function getLocationUsageCounts(db: Db): LocationCounts {
	const usage = new Map<string, number>();
	const storage = new Map<string, number>();
	const usageRows = db
		.prepare(
			'SELECT usage_location_id AS id, COUNT(*) AS count FROM items WHERE usage_location_id IS NOT NULL GROUP BY usage_location_id'
		)
		.all() as Array<{ id: string; count: number }>;
	for (const row of usageRows) usage.set(row.id, row.count);
	const storageRows = db
		.prepare(
			'SELECT storage_location_id AS id, COUNT(*) AS count FROM items WHERE storage_location_id IS NOT NULL GROUP BY storage_location_id'
		)
		.all() as Array<{ id: string; count: number }>;
	for (const row of storageRows) storage.set(row.id, row.count);
	return { usage, storage };
}

/** All IDs in the subtree rooted at `rootId` (including root). Empty if root is unknown. */
export function getDescendantIds(locations: Location[], rootId: string): string[] {
	const ids = new Set(locations.map((loc) => loc.id));
	if (!ids.has(rootId)) return [];
	const children = new Map<string, string[]>();
	for (const loc of locations) {
		if (!loc.parentId) continue;
		const list = children.get(loc.parentId) ?? [];
		list.push(loc.id);
		children.set(loc.parentId, list);
	}
	const result: string[] = [];
	const queue = [rootId];
	const seen = new Set<string>();
	while (queue.length > 0) {
		const current = queue.shift()!;
		if (seen.has(current)) continue;
		seen.add(current);
		result.push(current);
		for (const child of children.get(current) ?? []) queue.push(child);
	}
	return result;
}

function isInSubtree(db: Db, ancestorId: string, candidateId: string): boolean {
	const row = db
		.prepare(
			`WITH RECURSIVE tree(id) AS (
				SELECT ?
				UNION
				SELECT l.id FROM locations l JOIN tree t ON l.parent_id = t.id
			 )
			 SELECT 1 AS ok FROM tree WHERE id = ?`
		)
		.get(ancestorId, candidateId);
	return Boolean(row);
}

function ensureUniqueSibling(
	db: Db,
	norm: string,
	parentId: string | null,
	excludeId?: string
): void {
	const duplicate = excludeId
		? db
				.prepare(
					'SELECT id FROM locations WHERE parent_id IS ? AND name_norm = ? AND id <> ?'
				)
				.get(parentId, norm, excludeId)
		: db
				.prepare('SELECT id FROM locations WHERE parent_id IS ? AND name_norm = ?')
				.get(parentId, norm);
	if (duplicate) {
		throw new UserError('A location with this name already exists at this level.');
	}
}

export function createLocation(db: Db, nameInput: string, parentId: string | null): Location {
	const name = cleanName(nameInput);
	const norm = normalizeSearchText(name);
	if (!norm) throw new UserError('Name is required.');
	if (parentId) {
		const parent = getLocation(db, parentId);
		if (!parent) throw new UserError('Parent location not found.');
	}
	ensureUniqueSibling(db, norm, parentId);
	const id = newUuid();
	const now = nowIso();
	try {
		db.prepare(
			'INSERT INTO locations (id, name, name_norm, parent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
		).run(id, name, norm, parentId, now, now);
	} catch {
		throw new UserError('A location with this name already exists at this level.');
	}
	return {
		id,
		name,
		nameNorm: norm,
		parentId,
		createdAt: now,
		updatedAt: now
	};
}

export function updateLocation(
	db: Db,
	id: string,
	nameInput: string,
	parentId: string | null
): Location {
	const existing = getLocation(db, id);
	if (!existing) throw new UserError('Location not found.');
	const name = cleanName(nameInput);
	const norm = normalizeSearchText(name);
	if (!norm) throw new UserError('Name is required.');

	if (parentId === id) {
		throw new UserError('A location cannot be its own parent.');
	}
	if (parentId) {
		const parent = getLocation(db, parentId);
		if (!parent) throw new UserError('Parent location not found.');
		if (isInSubtree(db, id, parentId)) {
			throw new UserError('A location cannot be moved into itself or one of its sub-locations.');
		}
	}
	ensureUniqueSibling(db, norm, parentId, id);
	const now = nowIso();
	try {
		db.prepare(
			'UPDATE locations SET name = ?, name_norm = ?, parent_id = ?, updated_at = ? WHERE id = ?'
		).run(name, norm, parentId, now, id);
	} catch {
		throw new UserError('A location with this name already exists at this level.');
	}
	return { ...existing, name, nameNorm: norm, parentId, updatedAt: now };
}

export function deleteLocation(db: Db, id: string): void {
	const existing = getLocation(db, id);
	if (!existing) throw new UserError('Location not found.');
	const childCount = (
		db.prepare('SELECT COUNT(*) AS count FROM locations WHERE parent_id = ?').get(id) as {
			count: number;
		}
	).count;
	if (childCount > 0) {
		throw new UserError(
			`Cannot delete this location: it still has ${childCount} sub-location${childCount === 1 ? '' : 's'}.`
		);
	}
	const itemCount = (
		db
			.prepare(
				'SELECT COUNT(*) AS count FROM items WHERE usage_location_id = ? OR storage_location_id = ?'
			)
			.get(id, id) as { count: number }
	).count;
	if (itemCount > 0) {
		throw new UserError(
			`Cannot delete this location: ${itemCount} item${itemCount === 1 ? '' : 's'} still reference it.`
		);
	}
	db.prepare('DELETE FROM locations WHERE id = ?').run(id);
}
