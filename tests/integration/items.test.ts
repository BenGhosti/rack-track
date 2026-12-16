import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb } from '../../src/lib/server/db';
import { UserError } from '../../src/lib/server/errors';
import {
	createItem,
	deleteItem,
	findItemsForScan,
	getDashboardData,
	getItemDetail,
	getItemOptions,
	listAllItems,
	listItems,
	parseItemFilters,
	updateItem,
	emptyItemFilters,
	type ItemFilters
} from '../../src/lib/server/items';
import {
	createLocation,
	deleteLocation,
	updateLocation,
	listLocations,
	buildLocationForest,
	getDescendantIds
} from '../../src/lib/server/locations';
import { labelUrl } from '../../src/lib/scan-utils';
import type { ItemInput } from '../../src/lib/server/validation';

let dir: string;

function input(overrides: Partial<ItemInput> = {}): ItemInput {
	return {
		name: 'Dell PowerEdge R720',
		categoryId: 'cat_server',
		status: 'in_use',
		usageLocationId: null,
		storageLocationId: null,
		parentItemId: null,
		manufacturer: 'Dell',
		model: 'PowerEdge R720',
		serialNumber: '',
		barcode: '',
		notes: '',
		...overrides
	};
}

function filters(overrides: Partial<ItemFilters> = {}): ItemFilters {
	return { ...emptyItemFilters(), ...overrides };
}

beforeEach(() => {
	closeDb();
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'racktrack-items-'));
	process.env.DATA_DIR = dir;
	process.env.NODE_ENV = 'test';
	process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
	process.env.TRUSTED_PROXIES = '';
});

afterEach(() => {
	closeDb();
	delete process.env.DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

describe('locations', () => {
	it('creates a tree, prevents cycles/duplicates and refuses unsafe deletes', () => {
		const db = getDb();
		const home = createLocation(db, 'Home', null);
		const rack = createLocation(db, 'Rack 1', home.id);
		const shelf = createLocation(db, 'Shelf A', home.id);
		const box = createLocation(db, 'Box 1', shelf.id);

		expect(() => createLocation(db, ' rack 1 ', home.id)).toThrow(UserError);
		expect(() => createLocation(db, 'Rack 1', null)).not.toThrow(); // same name at other level is fine
		expect(() => updateLocation(db, home.id, 'Home', rack.id)).toThrow(UserError);
		expect(() => updateLocation(db, home.id, 'Home', box.id)).toThrow(UserError);
		expect(() => updateLocation(db, home.id, 'Home', home.id)).toThrow(UserError);

		const all = listLocations(db);
		expect(getDescendantIds(all, home.id).sort()).toEqual(
			[home.id, rack.id, shelf.id, box.id].sort()
		);
		const forest = buildLocationForest(all);
		const homeNode = forest.find((node) => node.id === home.id)!;
		expect(homeNode.children.map((child) => child.name)).toEqual(['Rack 1', 'Shelf A']);

		// Rename and move.
		updateLocation(db, box.id, 'Box Alpha', rack.id);
		const after = listLocations(db);
		expect(getDescendantIds(after, shelf.id)).toEqual([shelf.id]);
		expect(getDescendantIds(after, rack.id).length).toBe(2);

		// Delete guard: children.
		expect(() => deleteLocation(db, rack.id)).toThrow(UserError);
		deleteLocation(db, box.id);
		expect(() => deleteLocation(db, 'does-not-exist')).toThrow(UserError);
	});
});

describe('items and hierarchy', () => {
	it('creates, updates, filters and searches items', () => {
		const db = getDb();
		const home = createLocation(db, 'Home', null);
		const rack = createLocation(db, 'Rack 1', home.id);
		const shelf = createLocation(db, 'Shelf A', home.id);
		const office = createLocation(db, 'Office', null);

		const serverId = createItem(
			db,
			input({
				name: 'Dell PowerEdge R720',
				manufacturer: 'Dell',
				usageLocationId: rack.id,
				storageLocationId: shelf.id,
				serialNumber: 'ABC123',
				barcode: '0123456789012',
				notes: 'Proxmox host; 100% production'
			})
		);
		const switchId = createItem(
			db,
			input({
				name: 'MikroTik CRS326',
				categoryId: 'cat_networking',
				status: 'stored',
				manufacturer: 'MikroTik',
				model: '',
				usageLocationId: office.id,
				storageLocationId: shelf.id
			})
		);
		const cableId = createItem(
			db,
			input({
				name: 'DAC Kabel 10G',
				categoryId: 'cat_cables',
				status: 'stored',
				manufacturer: 'Müller Kabel',
				model: '',
				barcode: '0123456789012',
				usageLocationId: null,
				storageLocationId: shelf.id
			})
		);

		// Text search (case/diacritic-insensitive) and literal LIKE wildcard handling.
		expect(listItems(db, filters({ q: 'poweredge' })).items.map((i) => i.id)).toEqual([serverId]);
		expect(listItems(db, filters({ q: 'muller' })).items.map((i) => i.id)).toEqual([cableId]);
		expect(listItems(db, filters({ q: '100%' })).items.map((i) => i.id)).toEqual([serverId]);
		expect(listItems(db, filters({ q: '%' })).items.map((i) => i.id)).toEqual([serverId]);
		expect(listItems(db, filters({ q: 'proxmox host' })).items.map((i) => i.id)).toEqual([serverId]);
		expect(listItems(db, filters({ q: 'zzz-no-match' })).total).toBe(0);

		// Status/category filters.
		expect(listItems(db, filters({ status: 'stored' })).total).toBe(2);
		expect(listItems(db, filters({ categoryId: 'cat_networking' })).items[0].id).toBe(switchId);

		// Location filters include descendants; usage and storage are independent.
		expect(listItems(db, filters({ usageLocationId: home.id })).items.map((i) => i.id)).toEqual([
			serverId
		]);
		expect(listItems(db, filters({ storageLocationId: home.id })).total).toBe(3);
		expect(listItems(db, filters({ storageLocationId: office.id })).total).toBe(0);

		// Sorting.
		expect(listItems(db, filters({ sort: 'name' })).items.map((i) => i.name)).toEqual([
			'DAC Kabel 10G',
			'Dell PowerEdge R720',
			'MikroTik CRS326'
		]);

		// Detail joins.
		const detail = getItemDetail(db, serverId)!;
		expect(detail.usagePath).toBe('Home / Rack 1');
		expect(detail.storagePath).toBe('Home / Shelf A');
		expect(detail.categoryName).toBe('Server');
		expect(getItemDetail(db, 'NOPE')).toBeNull();

		// Update.
		updateItem(db, cableId, {
			...input(),
			name: 'DAC Kabel 25G',
			categoryId: 'cat_cables',
			status: 'defective',
			storageLocationId: shelf.id
		});
		const updated = getItemDetail(db, cableId)!;
		expect(updated.name).toBe('DAC Kabel 25G');
		expect(updated.status).toBe('defective');
		expect(updated.categoryId).toBe('cat_cables');

		// Options include all locations and categories.
		const options = getItemOptions(db);
		expect(options.locations.map((l) => l.label)).toContain('Home / Rack 1');
		expect(options.categories.length).toBeGreaterThanOrEqual(7);

		const dashboard = getDashboardData(db);
		expect(dashboard.total).toBe(3);
		expect(dashboard.counts.stored).toBe(1);
		expect(dashboard.counts.defective).toBe(1);
		expect(dashboard.counts.in_use).toBe(1);
		expect(dashboard.recent).toHaveLength(3);
	});

	it('supports item hierarchy and blocks cycles and unsafe deletes', () => {
		const db = getDb();
		const serverId = createItem(db, input({ name: 'Server' }));
		const ramId = createItem(db, input({ name: 'RAM Stick', categoryId: 'cat_pc_components', parentItemId: serverId }));
		const diskId = createItem(db, input({ name: 'NVMe SSD', categoryId: 'cat_pc_components', parentItemId: serverId }));

		const server = getItemDetail(db, serverId)!;
		expect(server.components.map((c) => c.id).sort()).toEqual([diskId, ramId].sort());
		expect(getItemDetail(db, ramId)?.parentName).toBe('Server');

		// Self-parent and cycles are rejected.
		expect(() => updateItem(db, serverId, input({ name: 'Server', parentItemId: serverId }))).toThrow(UserError);
		expect(() => updateItem(db, serverId, input({ name: 'Server', parentItemId: ramId }))).toThrow(UserError);
		// Editing options exclude self and descendants.
		expect(getItemOptions(db, serverId).parentItems.map((p) => p.id)).not.toContain(ramId);
		expect(() => createItem(db, input({ name: 'Orphan', parentItemId: 'missing' }))).toThrow(UserError);
		expect(() => createItem(db, input({ name: 'Bad category', categoryId: 'missing' }))).toThrow(UserError);

		// Delete guard: parent has components.
		expect(() => deleteItem(db, serverId)).toThrow(UserError);
		// Delete leaf.
		expect(deleteItem(db, diskId)).toEqual({ imageIds: [] });
		expect(getItemDetail(db, diskId)).toBeNull();

		// Location delete guard when referenced by an item.
		const loc = createLocation(db, 'Rack', null);
		updateItem(db, ramId, input({ name: 'RAM Stick', categoryId: 'cat_pc_components', parentItemId: serverId, usageLocationId: loc.id }));
		expect(() => deleteLocation(db, loc.id)).toThrow(UserError);
		updateItem(db, ramId, input({ name: 'RAM Stick', categoryId: 'cat_pc_components', parentItemId: serverId }));
		deleteLocation(db, loc.id);
	});

	it('paginates large result sets and clamps the page', () => {
		const db = getDb();
		for (let i = 0; i < 27; i++) {
			createItem(db, input({ name: `Item ${String(i).padStart(2, '0')}`, status: 'stored' }));
		}
		const secondPage = listItems(db, filters({ page: 2, sort: 'name' }));
		expect(secondPage.total).toBe(27);
		expect(secondPage.page).toBe(2);
		expect(secondPage.pageCount).toBe(2);
		expect(secondPage.items).toHaveLength(3);
		const clamped = listItems(db, filters({ page: 99 }));
		expect(clamped.page).toBe(2);
		expect(listAllItems(db, filters({ sort: 'name' }))).toHaveLength(27);
	});

	it('parses filters defensively', () => {
		const parsed = parseItemFilters(
			new URLSearchParams('q=test&status=invalid&category=x&sort=evil&page=abc')
		);
		expect(parsed.status).toBe('');
		expect(parsed.sort).toBe('updated');
		expect(parsed.page).toBe(1);
		expect(parsed.categoryId).toBe('x');
	});
});

describe('scan lookup', () => {
	it('finds items by label URL, raw ID, barcode variants and duplicates', () => {
		const db = getDb();
		const origin = 'http://localhost:5173';
		const itemId = createItem(db, input({ name: 'Server', barcode: '0123456789012' }));
		const duplicateId = createItem(db, input({ name: 'Duplicate cable', barcode: '0123456789012' }));

		const byLabel = findItemsForScan(db, labelUrl(origin, itemId), origin);
		expect(byLabel.matches.map((m) => m.id)).toEqual([itemId]);

		const byRawId = findItemsForScan(db, itemId.toLowerCase(), origin);
		expect(byRawId.matches.map((m) => m.id)).toEqual([itemId]);

		// UPC-A variant without leading zero finds both items sharing the EAN.
		const byBarcode = findItemsForScan(db, '123456789012', origin);
		expect(byBarcode.matches.map((m) => m.id).sort()).toEqual([itemId, duplicateId].sort());
		expect(byBarcode.canCreateWithBarcode).toBe(false);

		const unknown = findItemsForScan(db, 'UNKNOWN-CODE-42', origin);
		expect(unknown.matches).toEqual([]);
		expect(unknown.canCreateWithBarcode).toBe(true);
		expect(unknown.code).toBe('UNKNOWN-CODE-42');

		const unknownLabel = findItemsForScan(db, `${origin}/i/AAAAAAAAAAAA`, origin);
		expect(unknownLabel.matches).toEqual([]);
		expect(unknownLabel.canCreateWithBarcode).toBe(false);

		expect(findItemsForScan(db, '   ', origin).matches).toEqual([]);
	});
});
