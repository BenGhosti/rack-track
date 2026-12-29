import {
	isItemStatus,
	ITEM_SORTS,
	ITEM_SORT_LABELS,
	type ItemSort,
	type ItemStatus
} from '../constants';
import {
	barcodeVariants,
	extractItemIdFromScan,
	formatItemId,
	normalizeSearchText
} from '../scan-utils';
import { categoryExists, listCategories } from './categories';
import { generateItemId } from './crypto';
import { getDb, nowIso, type Db } from './db';
import { UserError } from './errors';
import {
	buildLocationPaths,
	getDescendantIds,
	getLocation,
	listLocations,
	type Location
} from './locations';
import type { ItemInput } from './validation';

export const PAGE_SIZE = 24;

export { ITEM_SORTS, ITEM_SORT_LABELS, type ItemSort };

export interface ItemFilters {
	q: string;
	status: ItemStatus | '';
	categoryId: string;
	usageLocationId: string;
	storageLocationId: string;
	sort: ItemSort;
	page: number;
}

export interface ItemImage {
	id: string;
	itemId: string;
	isCover: boolean;
	width: number;
	height: number;
	createdAt: string;
}

export interface ComponentSummary {
	id: string;
	name: string;
	quantity: number;
	status: ItemStatus;
	coverImageId: string | null;
}

export interface ItemSummary {
	id: string;
	name: string;
	quantity: number;
	categoryId: string;
	categoryName: string;
	status: ItemStatus;
	usageLocationId: string | null;
	usagePath: string;
	storageLocationId: string | null;
	storagePath: string;
	parentItemId: string | null;
	parentName: string;
	manufacturer: string;
	model: string;
	serialNumber: string;
	barcode: string;
	notes: string;
	createdAt: string;
	updatedAt: string;
	coverImageId: string | null;
	imageCount: number;
}

export interface ItemDetail extends ItemSummary {
	images: ItemImage[];
	components: ComponentSummary[];
}

export interface ItemOptions {
	categories: Array<{ id: string; name: string }>;
	locations: Array<{ id: string; label: string }>;
	parentItems: Array<{ id: string; label: string }>;
}

interface ItemRow {
	id: string;
	name: string;
	quantity: number;
	category_id: string;
	category_name: string;
	status: string;
	usage_location_id: string | null;
	storage_location_id: string | null;
	parent_item_id: string | null;
	parent_name: string | null;
	manufacturer: string;
	model: string;
	serial_number: string;
	barcode: string;
	notes: string;
	created_at: string;
	updated_at: string;
	cover_image_id: string | null;
	image_count: number;
}

interface ImageRow {
	id: string;
	item_id: string;
	is_cover: number;
	width: number;
	height: number;
	created_at: string;
}

const ITEM_FROM = `
	FROM items i
	JOIN categories c ON c.id = i.category_id
	LEFT JOIN locations ul ON ul.id = i.usage_location_id
	LEFT JOIN locations sl ON sl.id = i.storage_location_id
	LEFT JOIN items p ON p.id = i.parent_item_id
`;

const ITEM_SELECT = `
	SELECT i.*, c.name AS category_name, p.name AS parent_name,
		(SELECT img.id FROM item_images img
		 WHERE img.item_id = i.id
		 ORDER BY img.is_cover DESC, img.created_at ASC, img.id ASC LIMIT 1) AS cover_image_id,
		(SELECT COUNT(*) FROM item_images imgc WHERE imgc.item_id = i.id) AS image_count
	${ITEM_FROM}
`;

function mapItemRow(row: ItemRow, locationPaths: Map<string, string>): ItemSummary {
	return {
		id: row.id,
		name: row.name,
		quantity: row.quantity,
		categoryId: row.category_id,
		categoryName: row.category_name,
		status: isItemStatus(row.status) ? row.status : 'stored',
		usageLocationId: row.usage_location_id,
		usagePath: row.usage_location_id ? (locationPaths.get(row.usage_location_id) ?? '') : '',
		storageLocationId: row.storage_location_id,
		storagePath: row.storage_location_id ? (locationPaths.get(row.storage_location_id) ?? '') : '',
		parentItemId: row.parent_item_id,
		parentName: row.parent_name ?? '',
		manufacturer: row.manufacturer,
		model: row.model,
		serialNumber: row.serial_number,
		barcode: row.barcode,
		notes: row.notes,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		coverImageId: row.cover_image_id,
		imageCount: row.image_count
	};
}

export function emptyItemFilters(): ItemFilters {
	return {
		q: '',
		status: '',
		categoryId: '',
		usageLocationId: '',
		storageLocationId: '',
		sort: 'updated',
		page: 1
	};
}

export function parseItemFilters(params: URLSearchParams): ItemFilters {
	const q = (params.get('q') ?? '').trim().slice(0, 200);
	const statusRaw = params.get('status') ?? '';
	const status = isItemStatus(statusRaw) ? statusRaw : '';
	const cleanId = (key: string): string => {
		const value = (params.get(key) ?? '').trim();
		return value.length > 0 && value.length <= 64 ? value : '';
	};
	const sortRaw = params.get('sort') ?? '';
	const sort: ItemSort = (ITEM_SORTS as readonly string[]).includes(sortRaw)
		? (sortRaw as ItemSort)
		: 'updated';
	const pageRaw = params.get('page') ?? '';
	const pageNum = /^\d{1,6}$/.test(pageRaw) ? Number(pageRaw) : 1;
	return {
		q,
		status,
		categoryId: cleanId('category'),
		usageLocationId: cleanId('usage'),
		storageLocationId: cleanId('storage'),
		sort,
		page: Math.max(1, Math.min(pageNum, 100000))
	};
}

export function filtersToSearchParams(
	filters: Partial<ItemFilters>,
	overrides: Record<string, string | number | undefined> = {}
): URLSearchParams {
	const params = new URLSearchParams();
	const merged: Record<string, string | number | undefined> = {
		q: filters.q,
		status: filters.status,
		category: filters.categoryId,
		usage: filters.usageLocationId,
		storage: filters.storageLocationId,
		sort: filters.sort && filters.sort !== 'updated' ? filters.sort : undefined,
		page: filters.page && filters.page > 1 ? filters.page : undefined,
		...overrides
	};
	for (const [key, value] of Object.entries(merged)) {
		if (value === undefined || value === null || value === '') continue;
		params.set(key, String(value));
	}
	return params;
}

function escapeLike(value: string): string {
	return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

const SEARCH_COLUMNS = [
	'i.name_norm',
	'i.manufacturer_norm',
	'i.model_norm',
	'i.serial_norm',
	'i.barcode_norm',
	'i.notes_norm',
	'c.name_norm',
	'p.name_norm',
	'ul.name_norm',
	'sl.name_norm'
];

interface WhereParts {
	clause: string;
	params: Array<string | number>;
}

function buildWhere(db: Db, filters: ItemFilters, locations: Location[]): WhereParts {
	const clauses: string[] = [];
	const params: Array<string | number> = [];

	const tokens = normalizeSearchText(filters.q).split(' ').filter(Boolean).slice(0, 6);
	for (const token of tokens) {
		const like = `%${escapeLike(token)}%`;
		clauses.push(
			`(${SEARCH_COLUMNS.map((column) => `${column} LIKE ? ESCAPE '\\'`).join(' OR ')})`
		);
		for (let i = 0; i < SEARCH_COLUMNS.length; i++) params.push(like);
	}

	if (filters.status) {
		clauses.push('i.status = ?');
		params.push(filters.status);
	}
	if (filters.categoryId) {
		clauses.push('i.category_id = ?');
		params.push(filters.categoryId);
	}
	if (filters.usageLocationId) {
		const ids = getDescendantIds(locations, filters.usageLocationId);
		if (ids.length === 0) clauses.push('1 = 0');
		else {
			clauses.push(`i.usage_location_id IN (${ids.map(() => '?').join(', ')})`);
			params.push(...ids);
		}
	}
	if (filters.storageLocationId) {
		const ids = getDescendantIds(locations, filters.storageLocationId);
		if (ids.length === 0) clauses.push('1 = 0');
		else {
			clauses.push(`i.storage_location_id IN (${ids.map(() => '?').join(', ')})`);
			params.push(...ids);
		}
	}

	// Keep the unused db parameter for symmetry with other query builders.
	void db;
	return { clause: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

function orderBy(sort: ItemSort): string {
	switch (sort) {
		case 'name':
			return 'ORDER BY i.name_norm ASC, i.id ASC';
		case 'newest':
			return 'ORDER BY i.created_at DESC, i.name_norm ASC';
		case 'status':
			return `ORDER BY CASE i.status
				WHEN 'in_use' THEN 1 WHEN 'stored' THEN 2 WHEN 'defective' THEN 3 WHEN 'retired' THEN 4 ELSE 5 END ASC,
				i.name_norm ASC`;
		case 'updated':
		default:
			return 'ORDER BY i.updated_at DESC, i.name_norm ASC';
	}
}

export interface ItemListResult {
	items: ItemSummary[];
	total: number;
	page: number;
	pageCount: number;
	pageSize: number;
}

export function listItems(db: Db, filters: ItemFilters): ItemListResult {
	const locations = listLocations(db);
	const locationPaths = buildLocationPaths(locations);
	const where = buildWhere(db, filters, locations);
	const total = (
		db
			.prepare(`SELECT COUNT(*) AS total ${ITEM_FROM} ${where.clause}`)
			.get(...where.params) as { total: number }
	).total;
	const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
	const page = Math.min(Math.max(1, filters.page), pageCount);
	const offset = (page - 1) * PAGE_SIZE;
	const rows = db
		.prepare(
			`${ITEM_SELECT} ${where.clause} ${orderBy(filters.sort)} LIMIT ? OFFSET ?`
		)
		.all(...where.params, PAGE_SIZE, offset) as ItemRow[];
	return {
		items: rows.map((row) => mapItemRow(row, locationPaths)),
		total,
		page,
		pageCount,
		pageSize: PAGE_SIZE
	};
}

/** All matching items without pagination (CSV export / tests). */
export function listAllItems(db: Db, filters: ItemFilters): ItemSummary[] {
	const locations = listLocations(db);
	const locationPaths = buildLocationPaths(locations);
	const where = buildWhere(db, filters, locations);
	const rows = db
		.prepare(`${ITEM_SELECT} ${where.clause} ${orderBy(filters.sort)}`)
		.all(...where.params) as ItemRow[];
	return rows.map((row) => mapItemRow(row, locationPaths));
}

export function getItemSummary(db: Db, id: string): ItemSummary | null {
	const locationPaths = buildLocationPaths(listLocations(db));
	const row = db.prepare(`${ITEM_SELECT} WHERE i.id = ?`).get(id) as ItemRow | undefined;
	return row ? mapItemRow(row, locationPaths) : null;
}

export function getItemsByIds(db: Db, ids: string[]): ItemSummary[] {
	const unique = [...new Set(ids)].filter(Boolean).slice(0, 200);
	if (unique.length === 0) return [];
	const locations = listLocations(db);
	const locationPaths = buildLocationPaths(locations);
	const rows = db
		.prepare(`${ITEM_SELECT} WHERE i.id IN (${unique.map(() => '?').join(', ')})`)
		.all(...unique) as ItemRow[];
	const byId = new Map(rows.map((row) => [row.id, mapItemRow(row, locationPaths)]));
	return unique.map((id) => byId.get(id)).filter((item): item is ItemSummary => Boolean(item));
}

export function getItemDetail(db: Db, id: string): ItemDetail | null {
	const summary = getItemSummary(db, id);
	if (!summary) return null;
	const imageRows = db
		.prepare(
			`SELECT id, item_id, is_cover, width, height, created_at
			 FROM item_images WHERE item_id = ?
			 ORDER BY is_cover DESC, created_at ASC, id ASC`
		)
		.all(id) as ImageRow[];
	const componentRows = db
		.prepare(
			`SELECT i.id, i.name, i.quantity, i.status,
				(SELECT img.id FROM item_images img
				 WHERE img.item_id = i.id
				 ORDER BY img.is_cover DESC, img.created_at ASC, img.id ASC LIMIT 1) AS cover_image_id
			 FROM items i WHERE i.parent_item_id = ?
			 ORDER BY i.name_norm ASC, i.id ASC`
		)
		.all(id) as Array<{
		id: string;
		name: string;
		quantity: number;
		status: string;
		cover_image_id: string | null;
	}>;
	return {
		...summary,
		images: imageRows.map((row) => ({
			id: row.id,
			itemId: row.item_id,
			isCover: row.is_cover === 1,
			width: row.width,
			height: row.height,
			createdAt: row.created_at
		})),
		components: componentRows.map((row) => ({
			id: row.id,
			name: row.name,
			quantity: row.quantity,
			status: isItemStatus(row.status) ? row.status : 'stored',
			coverImageId: row.cover_image_id
		}))
	};
}

function assertCategory(db: Db, categoryId: string): void {
	if (!categoryExists(db, categoryId)) throw new UserError('Selected category does not exist.');
}

function assertOptionalLocation(
	db: Db,
	locationId: string | null,
	label: string
): void {
	if (locationId && !getLocation(db, locationId)) {
		throw new UserError(`${label} does not exist.`);
	}
}

function itemExists(db: Db, id: string): boolean {
	return Boolean(db.prepare('SELECT 1 AS ok FROM items WHERE id = ?').get(id));
}

function wouldCreateItemCycle(db: Db, itemId: string, parentId: string): boolean {
	let current: string | null = parentId;
	const seen = new Set<string>();
	while (current) {
		if (current === itemId) return true;
		if (seen.has(current)) return true;
		seen.add(current);
		const row = db.prepare('SELECT parent_item_id FROM items WHERE id = ?').get(current) as
			| { parent_item_id: string | null }
			| undefined;
		if (!row) return false;
		current = row.parent_item_id;
	}
	return false;
}

function assertParent(db: Db, itemId: string | null, parentId: string | null): void {
	if (!parentId) return;
	if (!itemExists(db, parentId)) throw new UserError('Parent item does not exist.');
	if (itemId && (parentId === itemId || wouldCreateItemCycle(db, itemId, parentId))) {
		throw new UserError('An item cannot be installed in itself or one of its own components.');
	}
}

function generateUniqueItemId(db: Db): string {
	for (let attempt = 0; attempt < 25; attempt++) {
		const id = generateItemId();
		if (!itemExists(db, id)) return id;
	}
	throw new Error('Could not generate a unique item ID');
}

export function createItem(db: Db = getDb(), input: ItemInput): string {
	assertCategory(db, input.categoryId);
	assertOptionalLocation(db, input.usageLocationId, 'Usage location');
	assertOptionalLocation(db, input.storageLocationId, 'Storage location');
	assertParent(db, null, input.parentItemId);

	const id = generateUniqueItemId(db);
	const now = nowIso();
	const barcode = input.barcode.trim();
	try {
		db.prepare(
			`INSERT INTO items (
				id, name, name_norm, quantity, category_id, status,
				usage_location_id, storage_location_id, parent_item_id,
				manufacturer, manufacturer_norm, model, model_norm,
				serial_number, serial_norm, barcode, barcode_norm,
				notes, notes_norm, created_at, updated_at
			 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		).run(
			id,
			input.name,
			normalizeSearchText(input.name),
			input.quantity,
			input.categoryId,
			input.status,
			input.usageLocationId,
			input.storageLocationId,
			input.parentItemId,
			input.manufacturer,
			normalizeSearchText(input.manufacturer),
			input.model,
			normalizeSearchText(input.model),
			input.serialNumber,
			normalizeSearchText(input.serialNumber),
			barcode,
			normalizeSearchText(barcode),
			input.notes,
			normalizeSearchText(input.notes),
			now,
			now
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : '';
		if (message.includes('FOREIGN KEY')) throw new UserError('A selected reference does not exist.');
		throw error;
	}
	return id;
}

export function updateItem(db: Db, id: string, input: ItemInput): void {
	if (!itemExists(db, id)) throw new UserError('Item not found.');
	assertCategory(db, input.categoryId);
	assertOptionalLocation(db, input.usageLocationId, 'Usage location');
	assertOptionalLocation(db, input.storageLocationId, 'Storage location');
	assertParent(db, id, input.parentItemId);

	const barcode = input.barcode.trim();
	const now = nowIso();
	try {
		db.prepare(
			`UPDATE items SET
				name = ?, name_norm = ?, quantity = ?, category_id = ?, status = ?,
				usage_location_id = ?, storage_location_id = ?, parent_item_id = ?,
				manufacturer = ?, manufacturer_norm = ?, model = ?, model_norm = ?,
				serial_number = ?, serial_norm = ?, barcode = ?, barcode_norm = ?,
				notes = ?, notes_norm = ?, updated_at = ?
			 WHERE id = ?`
		).run(
			input.name,
			normalizeSearchText(input.name),
			input.quantity,
			input.categoryId,
			input.status,
			input.usageLocationId,
			input.storageLocationId,
			input.parentItemId,
			input.manufacturer,
			normalizeSearchText(input.manufacturer),
			input.model,
			normalizeSearchText(input.model),
			input.serialNumber,
			normalizeSearchText(input.serialNumber),
			barcode,
			normalizeSearchText(barcode),
			input.notes,
			normalizeSearchText(input.notes),
			now,
			id
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : '';
		if (message.includes('FOREIGN KEY')) throw new UserError('A selected reference does not exist.');
		throw error;
	}
}

export function deleteItem(db: Db, id: string): { imageIds: string[] } {
	if (!itemExists(db, id)) throw new UserError('Item not found.');
	const childCount = (
		db.prepare('SELECT COUNT(*) AS count FROM items WHERE parent_item_id = ?').get(id) as {
			count: number;
		}
	).count;
	if (childCount > 0) {
		throw new UserError(
			`Cannot delete this item: it still has ${childCount} component${childCount === 1 ? '' : 's'}. Remove or reassign them first.`
		);
	}
	const images = db.prepare('SELECT id FROM item_images WHERE item_id = ?').all(id) as Array<{
		id: string;
	}>;
	db.prepare('DELETE FROM items WHERE id = ?').run(id);
	return { imageIds: images.map((image) => image.id) };
}

export function getItemOptions(db: Db, excludeId?: string): ItemOptions {
	const categories = listCategories(db).map((category) => ({
		id: category.id,
		name: category.name
	}));
	const locationPaths = buildLocationPaths(listLocations(db));
	const locations = [...locationPaths.entries()]
		.map(([id, label]) => ({ id, label }))
		.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));

	const all = db
		.prepare('SELECT id, name, parent_item_id FROM items ORDER BY name_norm ASC, id ASC')
		.all() as Array<{ id: string; name: string; parent_item_id: string | null }>;

	let excluded = new Set<string>();
	if (excludeId) {
		excluded.add(excludeId);
		// Exclude all descendants of the item being edited to prevent cycles.
		const children = new Map<string, string[]>();
		for (const row of all) {
			if (!row.parent_item_id) continue;
			const list = children.get(row.parent_item_id) ?? [];
			list.push(row.id);
			children.set(row.parent_item_id, list);
		}
		const queue = [excludeId];
		while (queue.length > 0) {
			const current = queue.shift()!;
			for (const child of children.get(current) ?? []) {
				if (!excluded.has(child)) {
					excluded.add(child);
					queue.push(child);
				}
			}
		}
	}

	return {
		categories,
		locations,
		parentItems: all
			.filter((row) => !excluded.has(row.id))
			.map((row) => ({ id: row.id, label: `${row.name} · ${formatItemId(row.id)}` }))
	};
}

export interface DashboardData {
	total: number;
	totalQuantity: number;
	counts: Record<ItemStatus, number>;
	recent: ItemSummary[];
	locationCount: number;
	categoryCount: number;
	itemsWithPhotos: number;
}

export function getDashboardData(db: Db = getDb()): DashboardData {
	const counts: Record<ItemStatus, number> = {
		in_use: 0,
		stored: 0,
		defective: 0,
		retired: 0
	};
	const rows = db
		.prepare('SELECT status, COUNT(*) AS count FROM items GROUP BY status')
		.all() as Array<{ status: string; count: number }>;
	let total = 0;
	for (const row of rows) {
		if (isItemStatus(row.status)) counts[row.status] = row.count;
		total += row.count;
	}

	const totalQuantity = (
		db.prepare('SELECT COALESCE(SUM(quantity), 0) AS total FROM items').get() as { total: number }
	).total;

	const locations = listLocations(db);
	const locationPaths = buildLocationPaths(locations);
	const recentRows = db
		.prepare(`${ITEM_SELECT} ORDER BY i.updated_at DESC, i.name_norm ASC LIMIT 5`)
		.all() as ItemRow[];

	return {
		total,
		totalQuantity,
		counts,
		recent: recentRows.map((row) => mapItemRow(row, locationPaths)),
		locationCount: locations.length,
		categoryCount: (
			db.prepare('SELECT COUNT(*) AS count FROM categories').get() as { count: number }
		).count,
		itemsWithPhotos: (
			db.prepare('SELECT COUNT(DISTINCT item_id) AS count FROM item_images').get() as {
				count: number;
			}
		).count
	};
}

export interface ScanResult {
	code: string;
	matches: ItemSummary[];
	canCreateWithBarcode: boolean;
}

export function findItemsForScan(
	db: Db,
	rawCode: string,
	publicOrigin: string
): ScanResult {
	const code = rawCode.trim().slice(0, 500);
	const result: ScanResult = { code, matches: [], canCreateWithBarcode: false };
	if (!code) return result;

	const idCandidate = extractItemIdFromScan(code, publicOrigin);
	if (idCandidate) {
		const match = getItemSummary(db, idCandidate);
		if (match) {
			result.matches = [match];
			return result;
		}
	}

	// Unknown label URLs should not be stored as a barcode.
	if (/^https?:\/\//i.test(code)) return result;

	const variants = barcodeVariants(code);
	if (variants.length > 0) {
		const locations = listLocations(db);
		const locationPaths = buildLocationPaths(locations);
		const rows = db
			.prepare(
				`${ITEM_SELECT} WHERE i.barcode IN (${variants.map(() => '?').join(', ')})
				 ORDER BY i.updated_at DESC, i.name_norm ASC`
			)
			.all(...variants) as ItemRow[];
		result.matches = rows.map((row) => mapItemRow(row, locationPaths));
	}
	result.canCreateWithBarcode = result.matches.length === 0;
	return result;
}

/** Find all items whose IDs or barcodes match, for tests/diagnostics. */
export function getItemIdExists(db: Db, id: string): boolean {
	return itemExists(db, id);
}
