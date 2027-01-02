import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { ITEM_STATUSES, MAX_ITEM_QUANTITY, STATUS_LABELS, type ItemStatus } from '../constants';
import {
	cleanText,
	formatItemId,
	normalizeItemIdInput,
	normalizeSearchText
} from '../scan-utils';
import { listCategories } from './categories';
import { getConfig } from './config';
import { getDb, type Db } from './db';
import { UserError } from './errors';
import { removeImageFiles } from './images';
import {
	createItem,
	deleteItem,
	emptyItemFilters,
	findItemsForScan,
	getDashboardData,
	getItemDetail,
	getItemSummary,
	listAllItems,
	updateItem,
	type ItemDetail,
	type ItemSummary
} from './items';
import { logEvent } from './log';
import {
	buildLocationForest,
	buildLocationPaths,
	createLocation,
	getLocationUsageCounts,
	listLocations
} from './locations';
import type { ItemInput } from './validation';

interface ToolResult {
	[key: string]: unknown;
	content: Array<{ type: 'text'; text: string }>;
	isError?: boolean;
}

/**
 * Tool capability annotations. There are no read-only scopes: every API key can read
 * and modify inventory data, so read tools and write tools are annotated accordingly.
 */
const READ_ONLY_ANNOTATIONS = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false
} as const;

const WRITE_ANNOTATIONS = {
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: false,
	openWorldHint: false
} as const;

const DELETE_ANNOTATIONS = {
	readOnlyHint: false,
	destructiveHint: true,
	idempotentHint: true,
	openWorldHint: false
} as const;

function jsonResult(data: unknown): ToolResult {
	return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function errorResult(message: string): ToolResult {
	return { content: [{ type: 'text', text: message }], isError: true };
}

async function safeTool(
	callback: () => ToolResult | Promise<ToolResult>
): Promise<ToolResult> {
	try {
		return await callback();
	} catch (error) {
		if (error instanceof UserError) return errorResult(error.message);
		throw error;
	}
}

function summarizeItem(item: ItemSummary) {
	return {
		id: formatItemId(item.id),
		name: item.name,
		quantity: item.quantity,
		category: item.categoryName,
		status: item.status,
		statusLabel: STATUS_LABELS[item.status] ?? item.status,
		manufacturer: item.manufacturer || null,
		model: item.model || null,
		serialNumber: item.serialNumber || null,
		barcode: item.barcode || null,
		usageLocation: item.usagePath || null,
		storageLocation: item.storagePath || null,
		installedIn: item.parentItemId
			? { id: formatItemId(item.parentItemId), name: item.parentName || null }
			: null,
		imageCount: item.imageCount,
		updatedAt: item.updatedAt
	};
}

function describeItem(detail: ItemDetail) {
	return {
		...summarizeItem(detail),
		notes: detail.notes || null,
		components: detail.components.map((component) => ({
			id: formatItemId(component.id),
			name: component.name,
			quantity: component.quantity,
			status: component.status,
			statusLabel: STATUS_LABELS[component.status] ?? component.status
		})),
		photos: detail.images.map((image) => ({
			isCover: image.isCover,
			width: image.width,
			height: image.height,
			createdAt: image.createdAt
		})),
		createdAt: detail.createdAt
	};
}

function normalizeLocationPath(value: string): string {
	return normalizeSearchText(value.replace(/\s*\/\s*/g, ' / ').replace(/^\/+|\/+$/g, ''));
}

function resolveCategoryId(db: Db, input: string): string {
	const categories = listCategories(db);
	const trimmed = input.trim();
	const byId = categories.find((category) => category.id === trimmed);
	if (byId) return byId.id;
	const wanted = normalizeSearchText(trimmed);
	const exact = categories.find((category) => normalizeSearchText(category.name) === wanted);
	if (exact) return exact.id;
	const partial = categories.filter((category) => normalizeSearchText(category.name).includes(wanted));
	if (partial.length === 1) return partial[0].id;
	throw new UserError(
		`Unknown category "${input}". Available categories: ${categories
			.map((category) => category.name)
			.join(', ')}.`
	);
}

function resolveLocationId(db: Db, input: string): string {
	const locations = listLocations(db);
	const paths = buildLocationPaths(locations);
	const trimmed = input.trim().replace(/^\/+|\/+$/g, '');
	const byId = locations.find((location) => location.id === trimmed);
	if (byId) return byId.id;
	const wanted = normalizeLocationPath(trimmed);
	if (!wanted) throw new UserError('Location must not be empty.');
	const matches = locations.filter((location) => {
		const path = normalizeLocationPath(paths.get(location.id) ?? location.name);
		return path === wanted || path.endsWith(` / ${wanted}`);
	});
	if (matches.length === 1) return matches[0].id;
	if (matches.length > 1) {
		throw new UserError(
			`Location "${input}" is ambiguous. Use the full path: ${matches
				.map((location) => paths.get(location.id) ?? location.name)
				.join(' | ')}.`
		);
	}
	const available = [...paths.values()].sort((a, b) => a.localeCompare(b));
	throw new UserError(
		`Unknown location "${input}". Existing locations: ${available.length > 0 ? available.join(' | ') : '(none)'}.`
	);
}

function resolveExistingItemId(db: Db, input: string): string {
	const id = normalizeItemIdInput(input);
	if (!getItemSummary(db, id)) {
		throw new UserError(`Item "${input}" was not found. Use search_items to find valid item IDs.`);
	}
	return id;
}

function cleanOptionalText(value: string | null | undefined): string {
	return value ? cleanText(value) : '';
}

export function createRackTrackMcpServer(keyId = 'unknown'): McpServer {
	const server = new McpServer(
		{ name: 'racktrack', version: '1.0.0' },
		{
			instructions:
				'RackTrack is a self-hosted hardware inventory. Tools with readOnlyHint=true only read data; other tools create, update or delete inventory items and locations. Item IDs are 12-character codes shown as XXXX-XXXX-XXXX (dashes optional). Categories and locations must already exist for create_item; use get_inventory_overview and list_locations first. Store serial numbers read from item labels or provided by the user in serialNumber. Deleting an item fails while it still has components.'
		}
	);

	// -----------------------------------------------------------------------
	// Read tools
	// -----------------------------------------------------------------------

	server.registerTool(
		'get_inventory_overview',
		{
			title: 'Inventory overview',
			description:
				'Get summary statistics for the hardware inventory: total item count, total unit quantity, counts per status, categories, location count and number of items with photos.',
			annotations: READ_ONLY_ANNOTATIONS
		},
		async () => {
			const db = getDb();
			const data = getDashboardData(db);
			return jsonResult({
				totalItems: data.total,
				totalQuantity: data.totalQuantity,
				counts: {
					in_use: data.counts.in_use,
					stored: data.counts.stored,
					defective: data.counts.defective,
					retired: data.counts.retired
				},
				statusLabels: STATUS_LABELS,
				categories: listCategories(db).map((category) => ({
					name: category.name,
					itemCount: category.itemCount
				})),
				locationCount: data.locationCount,
				itemsWithPhotos: data.itemsWithPhotos
			});
		}
	);

	server.registerTool(
		'search_items',
		{
			title: 'Search inventory items',
			description:
				'Search and filter hardware items. All filters are optional and combined (AND). Returns compact item summaries; use get_item for full details including notes and components.',
			inputSchema: z.object({
				query: z
					.string()
					.trim()
					.max(200)
					.optional()
					.describe(
						'Free-text search across name, manufacturer, model, serial number, barcode, notes, category and location names'
					),
				status: z
					.enum(ITEM_STATUSES)
					.optional()
					.describe('Filter by status: in_use, stored, defective or retired'),
				category: z
					.string()
					.trim()
					.min(1)
					.max(60)
					.optional()
					.describe('Filter by category name, e.g. "Server" or "Networking"'),
				location: z
					.string()
					.trim()
					.min(1)
					.max(200)
					.optional()
					.describe(
						'Filter by usage or storage location path fragment, e.g. "Rack 1" or "Home / Basement"'
					),
				limit: z
					.number()
					.int()
					.min(1)
					.max(100)
					.optional()
					.describe('Maximum number of results to return (default 25, max 100)')
			}),
			annotations: READ_ONLY_ANNOTATIONS
		},
		async (args) =>
			safeTool(() => {
				const db = getDb();
				const limit = args.limit ?? 25;
				const categoryId = args.category ? resolveCategoryId(db, args.category) : '';

				let items = listAllItems(db, {
					...emptyItemFilters(),
					q: args.query ?? '',
					status: args.status ?? '',
					categoryId,
					sort: 'name'
				});

				if (args.location) {
					const locations = listLocations(db);
					const paths = buildLocationPaths(locations);
					const wanted = normalizeLocationPath(args.location);
					const matchingIds = new Set(
						locations
							.filter((location) => {
								const path = normalizeLocationPath(paths.get(location.id) ?? location.name);
								return path.includes(wanted);
							})
							.map((location) => location.id)
					);
					items = items.filter(
						(item) =>
							(item.usageLocationId !== null && matchingIds.has(item.usageLocationId)) ||
							(item.storageLocationId !== null && matchingIds.has(item.storageLocationId))
					);
				}

				const totalMatches = items.length;
				const limited = items.slice(0, limit);
				return jsonResult({
					totalMatches,
					returned: limited.length,
					limit,
					items: limited.map(summarizeItem)
				});
			})
	);

	server.registerTool(
		'get_item',
		{
			title: 'Get item details',
			description:
				'Get full details of one hardware item by ID: all fields, notes, installed parent, components and photo metadata.',
			inputSchema: z.object({
				id: z
					.string()
					.trim()
					.min(1)
					.max(64)
					.describe('Item ID, e.g. "7K3M-9QX2-AB4C" (dashes optional)')
			}),
			annotations: READ_ONLY_ANNOTATIONS
		},
		async (args) =>
			safeTool(() => {
				const db = getDb();
				const detail = getItemDetail(db, normalizeItemIdInput(args.id));
				if (!detail) {
					return errorResult(
						`Item "${args.id}" was not found. Use search_items to find valid item IDs.`
					);
				}
				return jsonResult(describeItem(detail));
			})
	);

	server.registerTool(
		'find_by_code',
		{
			title: 'Find item by code',
			description:
				'Look up items by barcode (EAN/UPC/Code128 etc.), RackTrack QR label URL (https://.../i/<id>) or raw item ID. Returns all matching items.',
			inputSchema: z.object({
				code: z
					.string()
					.trim()
					.min(1)
					.max(500)
					.describe('Scanned barcode, RackTrack label URL or item ID')
			}),
			annotations: READ_ONLY_ANNOTATIONS
		},
		async (args) =>
			safeTool(() => {
				const db = getDb();
				const result = findItemsForScan(db, args.code, getConfig().publicOrigin);
				return jsonResult({
					code: result.code,
					matchCount: result.matches.length,
					matches: result.matches.map(summarizeItem)
				});
			})
	);

	server.registerTool(
		'list_locations',
		{
			title: 'List locations',
			description:
				'List all locations as full paths ("Parent / Child") with usage/storage item counts. Use these paths in create_item and update_item.',
			annotations: READ_ONLY_ANNOTATIONS
		},
		async () => {
			const db = getDb();
			const locations = listLocations(db);
			const counts = getLocationUsageCounts(db);
			const forest = buildLocationForest(locations, counts);
			const rows: Array<{
				id: string;
				path: string;
				usageItems: number;
				storageItems: number;
				subLocations: number;
			}> = [];
			const walk = (nodes: typeof forest): void => {
				for (const node of nodes) {
					rows.push({
						id: node.id,
						path: node.path,
						usageItems: node.usageCount,
						storageItems: node.storageCount,
						subLocations: node.children.length
					});
					walk(node.children);
				}
			};
			walk(forest);
			rows.sort((a, b) => a.path.localeCompare(b.path));
			return jsonResult({ locationCount: rows.length, locations: rows });
		}
	);

	// -----------------------------------------------------------------------
	// Write tools
	// -----------------------------------------------------------------------

	server.registerTool(
		'create_item',
		{
			title: 'Create inventory item',
			description:
				'Create a new hardware item. Category must be an existing category name (see get_inventory_overview). Locations are existing location paths or unique names (see list_locations); they are not created automatically. Include serialNumber when the user or a photo label provides one. Items are created without photos; photos can be added in the RackTrack web UI. Quantity represents how many identical units the item record stands for (default 1).',
			inputSchema: z.object({
				name: z.string().trim().min(1).max(120).describe('Item name, e.g. "Dell PowerEdge R720"'),
				quantity: z
					.number()
					.int()
					.min(1)
					.max(MAX_ITEM_QUANTITY)
					.optional()
					.describe(
						`Number of identical units this item represents (default: 1, max: ${MAX_ITEM_QUANTITY})`
					),
				category: z
					.string()
					.trim()
					.min(1)
					.max(60)
					.describe('Existing category name, e.g. "Server", "Networking", "Storage"'),
				status: z
					.enum(ITEM_STATUSES)
					.optional()
					.describe('Status: in_use, stored, defective or retired (default: stored)'),
				usageLocation: z
					.string()
					.trim()
					.min(1)
					.max(200)
					.optional()
					.describe('Existing usage location, full path or unique name, e.g. "Home / Office / Rack 1"'),
				storageLocation: z
					.string()
					.trim()
					.min(1)
					.max(200)
					.optional()
					.describe('Existing storage location, full path or unique name'),
				installedIn: z
					.string()
					.trim()
					.min(1)
					.max(64)
					.optional()
					.describe('Parent item ID if this item is a component installed in another item'),
				manufacturer: z.string().trim().max(100).optional(),
				model: z.string().trim().max(100).optional(),
				serialNumber: z
					.string()
					.trim()
					.max(120)
					.optional()
					.describe(
						'Serial number from the item label or user (max 120 characters). Transcribe exactly; omit if unknown'
					),
				barcode: z.string().trim().max(200).optional(),
				notes: z.string().max(5000).optional()
			}),
			annotations: WRITE_ANNOTATIONS
		},
		async (args) =>
			safeTool(() => {
				const db = getDb();
				const name = cleanText(args.name);
				if (!name) return errorResult('Name must contain at least one visible character.');
				const input: ItemInput = {
					name,
					quantity: args.quantity ?? 1,
					categoryId: resolveCategoryId(db, args.category),
					status: (args.status ?? 'stored') as ItemStatus,
					usageLocationId: args.usageLocation ? resolveLocationId(db, args.usageLocation) : null,
					storageLocationId: args.storageLocation
						? resolveLocationId(db, args.storageLocation)
						: null,
					parentItemId: args.installedIn ? resolveExistingItemId(db, args.installedIn) : null,
					manufacturer: cleanOptionalText(args.manufacturer),
					model: cleanOptionalText(args.model),
					serialNumber: cleanOptionalText(args.serialNumber),
					barcode: cleanOptionalText(args.barcode),
					notes: cleanOptionalText(args.notes)
				};
				const itemId = createItem(db, input);
				logEvent('mcp.item.created', { keyId, itemId });
				return jsonResult({
					created: true,
					item: summarizeItem(getItemSummary(db, itemId)!)
				});
			})
	);

	server.registerTool(
		'update_item',
		{
			title: 'Update inventory item',
			description:
				'Update fields of an existing item. Only provided fields are changed. Set optional nullable fields (usageLocation, storageLocation, installedIn, manufacturer, model, serialNumber, barcode, notes) to null to clear them. Quantity must be a positive integer; omit it to keep the current quantity.',
			inputSchema: z.object({
				id: z.string().trim().min(1).max(64).describe('Item ID, dashes optional'),
				name: z.string().trim().min(1).max(120).optional(),
				quantity: z
					.number()
					.int()
					.min(1)
					.max(MAX_ITEM_QUANTITY)
					.optional()
					.describe(
						`Number of identical units (positive integer, max ${MAX_ITEM_QUANTITY}); omit to keep current`
					),
				category: z.string().trim().min(1).max(60).optional().describe('Existing category name'),
				status: z.enum(ITEM_STATUSES).optional(),
				usageLocation: z
					.string()
					.trim()
					.min(1)
					.max(200)
					.nullable()
					.optional()
					.describe('Existing location path/name, or null to clear'),
				storageLocation: z
					.string()
					.trim()
					.min(1)
					.max(200)
					.nullable()
					.optional()
					.describe('Existing location path/name, or null to clear'),
				installedIn: z
					.string()
					.trim()
					.min(1)
					.max(64)
					.nullable()
					.optional()
					.describe('Parent item ID, or null to detach'),
				manufacturer: z.string().trim().max(100).nullable().optional(),
				model: z.string().trim().max(100).nullable().optional(),
				serialNumber: z
					.string()
					.trim()
					.max(120)
					.nullable()
					.optional()
					.describe(
						'Serial number from the item label or user (max 120 characters), or null to clear. Transcribe exactly'
					),
				barcode: z.string().trim().max(200).nullable().optional(),
				notes: z.string().max(5000).nullable().optional()
			}),
			annotations: WRITE_ANNOTATIONS
		},
		async (args) =>
			safeTool(() => {
				const db = getDb();
				const id = normalizeItemIdInput(args.id);
				const current = getItemDetail(db, id);
				if (!current) {
					return errorResult(
						`Item "${args.id}" was not found. Use search_items to find valid item IDs.`
					);
				}
				const nextName = args.name !== undefined ? cleanText(args.name) : current.name;
				if (!nextName) return errorResult('Name must contain at least one visible character.');
				const input: ItemInput = {
					name: nextName,
					quantity: args.quantity !== undefined ? args.quantity : current.quantity,
					categoryId:
						args.category !== undefined
							? resolveCategoryId(db, args.category)
							: current.categoryId,
					status: (args.status ?? current.status) as ItemStatus,
					usageLocationId:
						'usageLocation' in args
							? args.usageLocation
								? resolveLocationId(db, args.usageLocation)
								: null
							: current.usageLocationId,
					storageLocationId:
						'storageLocation' in args
							? args.storageLocation
								? resolveLocationId(db, args.storageLocation)
								: null
							: current.storageLocationId,
					parentItemId:
						'installedIn' in args
							? args.installedIn
								? resolveExistingItemId(db, args.installedIn)
								: null
							: current.parentItemId,
					manufacturer:
						'manufacturer' in args
							? cleanOptionalText(args.manufacturer)
							: current.manufacturer,
					model: 'model' in args ? cleanOptionalText(args.model) : current.model,
					serialNumber:
						'serialNumber' in args
							? cleanOptionalText(args.serialNumber)
							: current.serialNumber,
					barcode: 'barcode' in args ? cleanOptionalText(args.barcode) : current.barcode,
					notes: 'notes' in args ? cleanOptionalText(args.notes) : current.notes
				};
				updateItem(db, id, input);
				logEvent('mcp.item.updated', { keyId, itemId: id });
				return jsonResult({
					updated: true,
					item: summarizeItem(getItemSummary(db, id)!)
				});
			})
	);

	server.registerTool(
		'delete_item',
		{
			title: 'Delete inventory item',
			description:
				'Permanently delete an item and all of its photos. Fails if the item still has components installed in it; delete or reassign those items first. This action cannot be undone.',
			inputSchema: z.object({
				id: z.string().trim().min(1).max(64).describe('Item ID, dashes optional')
			}),
			annotations: DELETE_ANNOTATIONS
		},
		async (args) =>
			safeTool(() => {
				const db = getDb();
				const id = normalizeItemIdInput(args.id);
				const existing = getItemSummary(db, id);
				if (!existing) {
					return errorResult(
						`Item "${args.id}" was not found. Use search_items to find valid item IDs.`
					);
				}
				let imageIds: string[];
				try {
					({ imageIds } = deleteItem(db, id));
				} catch (error) {
					if (error instanceof UserError) return errorResult(error.message);
					throw error;
				}
				removeImageFiles(getConfig(), id, imageIds);
				logEvent('mcp.item.deleted', { keyId, itemId: id });
				return jsonResult({
					deleted: true,
					id: formatItemId(id),
					name: existing.name
				});
			})
	);

	server.registerTool(
		'create_location',
		{
			title: 'Create location',
			description:
				'Create a new location. Optionally nest it under an existing parent location (full path or unique name). Location names must be unique among siblings.',
			inputSchema: z.object({
				name: z.string().trim().min(1).max(60).describe('Name of the new location, e.g. "Rack 2"'),
				parent: z
					.string()
					.trim()
					.min(1)
					.max(200)
					.optional()
					.describe('Existing parent location path or unique name; omit for a top-level location')
			}),
			annotations: WRITE_ANNOTATIONS
		},
		async (args) =>
			safeTool(() => {
				const db = getDb();
				const parentId = args.parent ? resolveLocationId(db, args.parent) : null;
				const location = createLocation(db, args.name, parentId);
				const paths = buildLocationPaths(listLocations(db));
				logEvent('mcp.location.created', { keyId, locationId: location.id });
				return jsonResult({
					created: true,
					location: {
						id: location.id,
						name: location.name,
						path: paths.get(location.id) ?? location.name
					}
				});
			})
	);

	return server;
}

/**
 * Stateless MCP Streamable HTTP handler.
 * Serves MCP 2026-07-28 clients natively (single JSON responses) and 2025-era clients
 * statelessly (JSON or SSE, handled by the client's Streamable HTTP transport).
 */
export const rackTrackMcpHandler = createMcpHandler((ctx) =>
	createRackTrackMcpServer(ctx.authInfo?.clientId ?? 'unknown')
);
