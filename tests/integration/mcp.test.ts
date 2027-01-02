import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	API_KEY_PREFIX,
	MAX_ACTIVE_API_KEYS,
	authenticateApiKey,
	createApiKey,
	listApiKeys,
	revokeApiKey
} from '../../src/lib/server/api-keys';
import { sha256Hex } from '../../src/lib/server/crypto';
import { closeDb, getDb } from '../../src/lib/server/db';
import { UserError } from '../../src/lib/server/errors';
import { createItem, emptyItemFilters, listAllItems } from '../../src/lib/server/items';
import { listLocations } from '../../src/lib/server/locations';
import { rackTrackMcpHandler } from '../../src/lib/server/mcp';
import type { ItemInput } from '../../src/lib/server/validation';

let dir: string;

function input(overrides: Partial<ItemInput> = {}): ItemInput {
	return {
		name: 'Dell PowerEdge R720',
		quantity: 1,
		categoryId: 'cat_server',
		status: 'in_use',
		usageLocationId: null,
		storageLocationId: null,
		parentItemId: null,
		manufacturer: 'Dell',
		model: 'PowerEdge R720',
		serialNumber: 'ABC123',
		barcode: '0123456789012',
		notes: 'Proxmox host',
		...overrides
	};
}

async function rawMcp(body: unknown) {
	return rackTrackMcpHandler.fetch(
		new Request('http://localhost/mcp', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream'
			},
			body: JSON.stringify(body)
		})
	);
}

/** Legacy (2025-era) responses may be plain JSON or a Streamable HTTP SSE stream. */
async function parseRpc(response: Response): Promise<any> {
	const text = await response.text();
	const contentType = response.headers.get('content-type') ?? '';
	if (contentType.includes('text/event-stream')) {
		const dataLines = text
			.split(/\r?\n/)
			.filter((line) => line.startsWith('data:'))
			.map((line) => line.slice(5).trim())
			.filter(Boolean);
		return dataLines.length > 0 ? JSON.parse(dataLines[dataLines.length - 1]) : null;
	}
	return text ? JSON.parse(text) : null;
}

async function legacyCall(name: string, args: Record<string, unknown> = {}) {
	const response = await rawMcp({
		jsonrpc: '2.0',
		id: 10,
		method: 'tools/call',
		params: { name, arguments: args }
	});
	expect(response.status).toBe(200);
	const payload = await parseRpc(response);
	const text = payload?.result?.content?.[0]?.text ?? payload?.error?.message ?? '';
	let data: any = null;
	try {
		data = JSON.parse(text);
	} catch {
		// plain-text error result
	}
	return { text, data, isError: Boolean(payload?.result?.isError || payload?.error) };
}

beforeEach(() => {
	closeDb();
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'racktrack-mcp-'));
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

describe('API keys', () => {
	it('creates high-entropy keys, stores only hashes and authenticates them', () => {
		const db = getDb();
		const { key, token } = createApiKey(db, 'Claude Desktop');
		expect(token.startsWith(API_KEY_PREFIX)).toBe(true);
		expect(token.length).toBeGreaterThan(40);
		expect(key.keyPrefix).toBe(token.slice(0, 12));
		expect(key.name).toBe('Claude Desktop');
		expect(key.lastUsedAt).toBeNull();

		const stored = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(key.id) as {
			key_hash: string;
			key_prefix: string;
		};
		expect(stored.key_hash).toBe(sha256Hex(token));
		expect(stored.key_hash).not.toContain(token);
		expect(stored.key_prefix).toBe(token.slice(0, 12));

		const listed = listApiKeys(db);
		expect(listed).toHaveLength(1);
		expect(JSON.stringify(listed)).not.toContain(token);

		// Wrong/unknown/revoked keys are rejected.
		expect(authenticateApiKey(db, 'rtk_' + 'x'.repeat(43), '203.0.113.1')).toBeNull();
		expect(authenticateApiKey(db, token.slice(4), '203.0.113.1')).toBeNull();
		expect(authenticateApiKey(db, token.slice(0, -1) + 'A', '203.0.113.1')).not.toEqual(
			expect.objectContaining({ id: key.id })
		);

		const authenticated = authenticateApiKey(db, token, '203.0.113.7');
		expect(authenticated?.id).toBe(key.id);
		expect(authenticated?.lastUsedIp).toBe('203.0.113.7');
		expect(authenticated?.lastUsedAt).toBeTruthy();

		expect(revokeApiKey(db, key.id)).toBe(true);
		expect(revokeApiKey(db, key.id)).toBe(false);
		expect(authenticateApiKey(db, token, '203.0.113.7')).toBeNull();
		expect(listApiKeys(db)).toHaveLength(0);
	});

	it('defaults names, validates length and limits active keys', () => {
		const db = getDb();
		const { key } = createApiKey(db, '   ');
		expect(key.name).toBe('MCP client');
		expect(() => createApiKey(db, 'x'.repeat(61))).toThrow(UserError);

		for (let i = 0; i < MAX_ACTIVE_API_KEYS - 1; i++) createApiKey(db, `Key ${i}`);
		expect(listApiKeys(db)).toHaveLength(MAX_ACTIVE_API_KEYS);
		expect(() => createApiKey(db, 'One too many')).toThrow(/At most 10/);
		revokeApiKey(db, key.id);
		expect(listApiKeys(db)).toHaveLength(MAX_ACTIVE_API_KEYS - 1);
		expect(() => createApiKey(db, 'Replacement')).not.toThrow();
	});
});

describe('MCP handler (2025-era stateless JSON-RPC)', () => {
	it('initializes, lists read/write tools and performs read & write operations', async () => {
		const db = getDb();
		const pingResponse = await rawMcp({ jsonrpc: '2.0', id: 99, method: 'ping' });
		expect(pingResponse.status).toBe(200);
		expect((await parseRpc(pingResponse)).result).toEqual({});

		// Create some base data.
		createItem(db, input({ name: 'Dell PowerEdge R720', quantity: 3, barcode: '0123456789012' }));
		createItem(
			db,
			input({
				name: 'MikroTik CRS326',
				categoryId: 'cat_networking',
				status: 'stored',
				barcode: '',
				manufacturer: 'MikroTik',
				model: 'CRS326'
			})
		);

		// Legacy initialization handshake.
		const initResponse = await rawMcp({
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {
				protocolVersion: '2025-11-25',
				capabilities: {},
				clientInfo: { name: 'vitest', version: '1.0.0' }
			}
		});
		expect(initResponse.status).toBe(200);
		const init = (await parseRpc(initResponse)) as {
			result: {
				protocolVersion: string;
				serverInfo: { name: string; version: string };
				capabilities: Record<string, unknown>;
				instructions?: string;
			};
		};
		expect(init.result.protocolVersion).toBe('2025-11-25');
		expect(init.result.serverInfo).toMatchObject({ name: 'racktrack', version: '1.0.0' });
		expect(init.result.capabilities.tools).toBeTruthy();
		expect(init.result.instructions).toContain('readOnlyHint');

		// Initialized notification is accepted.
		const initialized = await rawMcp({ jsonrpc: '2.0', method: 'notifications/initialized' });
		expect([202, 200]).toContain(initialized.status);

		// Tools list.
		const listResponse = await rawMcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
		expect(listResponse.status).toBe(200);
		const list = (await parseRpc(listResponse)) as {
			result: { tools: Array<{ name: string; annotations?: Record<string, boolean>; inputSchema?: any }> };
		};
		const tools = new Map(list.result.tools.map((tool) => [tool.name, tool]));
		expect([...tools.keys()].sort()).toEqual(
			[
				'create_item',
				'create_location',
				'delete_item',
				'find_by_code',
				'get_inventory_overview',
				'get_item',
				'list_locations',
				'search_items',
				'update_item'
			].sort()
		);
		expect(tools.get('search_items')?.annotations?.readOnlyHint).toBe(true);
		expect(tools.get('create_item')?.annotations?.readOnlyHint).toBe(false);
		expect(tools.get('update_item')?.annotations?.readOnlyHint).toBe(false);
		expect(tools.get('delete_item')?.annotations?.destructiveHint).toBe(true);
		expect(tools.get('create_item')?.inputSchema?.required).toContain('name');
		expect(tools.get('create_item')?.inputSchema?.required).toContain('category');
		expect(tools.get('create_item')?.inputSchema?.properties?.quantity).toBeTruthy();
		expect(tools.get('update_item')?.inputSchema?.properties?.quantity).toBeTruthy();

		// Read tools.
		const overview = await legacyCall('get_inventory_overview');
		expect(overview.isError).toBe(false);
		expect(overview.data.totalItems).toBe(2);
		expect(overview.data.totalQuantity).toBe(4);
		expect(overview.data.categories.map((c: any) => c.name)).toContain('Networking');

		const search = await legacyCall('search_items', { query: 'poweredge' });
		expect(search.data.totalMatches).toBe(1);
		expect(search.data.items[0].name).toBe('Dell PowerEdge R720');
		expect(search.data.items[0].quantity).toBe(3);
		const serverId = search.data.items[0].id as string;

		const filtered = await legacyCall('search_items', { category: 'Networking', status: 'stored' });
		expect(filtered.data.totalMatches).toBe(1);
		expect(filtered.data.items[0].name).toBe('MikroTik CRS326');

		const unknownCategory = await legacyCall('search_items', { category: 'Nope' });
		expect(unknownCategory.isError).toBe(true);
		expect(unknownCategory.text).toContain('Unknown category');

		const detail = await legacyCall('get_item', { id: serverId });
		expect(detail.isError).toBe(false);
		expect(detail.data.notes).toBe('Proxmox host');
		expect(detail.data.barcode).toBe('0123456789012');
		expect(detail.data.quantity).toBe(3);

		const missing = await legacyCall('get_item', { id: 'AAAAAAAAAAAA' });
		expect(missing.isError).toBe(true);

		const byCode = await legacyCall('find_by_code', { code: '0123456789012' });
		expect(byCode.data.matchCount).toBe(1);
		expect(byCode.data.matches[0].id).toBe(serverId);

		// Write tools: locations.
		const top = await legacyCall('create_location', { name: 'Lab' });
		expect(top.isError).toBe(false);
		expect(top.data.location.path).toBe('Lab');
		const rack = await legacyCall('create_location', { name: 'Rack 1', parent: 'Lab' });
		expect(rack.data.location.path).toBe('Lab / Rack 1');
		const duplicate = await legacyCall('create_location', { name: 'Rack 1', parent: 'Lab' });
		expect(duplicate.isError).toBe(true);

		const locations = await legacyCall('list_locations');
		expect(locations.data.locations.map((l: any) => l.path)).toEqual(
			expect.arrayContaining(['Lab', 'Lab / Rack 1'])
		);

		// Write tools: create item using unique-name location resolution.
		const created = await legacyCall('create_item', {
			name: 'Lab Switch',
			category: 'networking',
			status: 'in_use',
			quantity: 4,
			usageLocation: 'Rack 1',
			storageLocation: 'Lab',
			manufacturer: 'TP-Link',
			model: 'TL-SG108E',
			serialNumber: 'LAB-001',
			barcode: '4006381333931',
			notes: 'Line 1\nLine 2'
		});
		expect(created.isError, created.text).toBe(false);
		expect(created.data.created).toBe(true);
		const itemId = created.data.item.id as string;
		expect(created.data.item.usageLocation).toBe('Lab / Rack 1');
		expect(created.data.item.storageLocation).toBe('Lab');
		expect(created.data.item.status).toBe('in_use');
		expect(created.data.item.quantity).toBe(4);
		expect(created.data.item.serialNumber).toBe('LAB-001');

		const createdBad = await legacyCall('create_item', { name: 'Bad', category: 'Nonexistent' });
		expect(createdBad.isError).toBe(true);
		expect(createdBad.text).toContain('Unknown category');
		const createdBadLocation = await legacyCall('create_item', {
			name: 'Bad',
			category: 'Server',
			usageLocation: 'Nowhere'
		});
		expect(createdBadLocation.isError).toBe(true);
		expect(createdBadLocation.text).toContain('Unknown location');

		// Write tools: update item (partial update + clearing with null).
		const updated = await legacyCall('update_item', {
			id: itemId,
			status: 'defective',
			quantity: 2,
			storageLocation: null,
			notes: 'Fan noisy',
			manufacturer: null,
			serialNumber: 'LAB-002'
		});
		expect(updated.isError, updated.text).toBe(false);
		expect(updated.data.item.status).toBe('defective');
		expect(updated.data.item.quantity).toBe(2);
		expect(updated.data.item.storageLocation).toBeNull();
		expect(updated.data.item.usageLocation).toBe('Lab / Rack 1');
		expect(updated.data.item.manufacturer).toBeNull();
		expect(updated.data.item.serialNumber).toBe('LAB-002');
		const detailAfter = await legacyCall('get_item', { id: itemId });
		expect(detailAfter.data.notes).toBe('Fan noisy');
		expect(detailAfter.data.model).toBe('TL-SG108E');
		expect(detailAfter.data.quantity).toBe(2);
		expect(detailAfter.data.serialNumber).toBe('LAB-002');

		const foundBySerial = await legacyCall('search_items', { query: 'LAB-002' });
		expect(foundBySerial.isError, foundBySerial.text).toBe(false);
		expect(foundBySerial.data.totalMatches).toBe(1);
		expect(foundBySerial.data.items[0].id).toBe(itemId);
		expect(foundBySerial.data.items[0].serialNumber).toBe('LAB-002');

		// Hierarchy: component cannot be deleted before children are gone.
		const component = await legacyCall('create_item', {
			name: 'SFP Module',
			category: 'Networking',
			quantity: 8,
			installedIn: itemId
		});
		expect(component.isError).toBe(false);
		expect(component.data.item.quantity).toBe(8);
		const componentId = component.data.item.id as string;
		const parentDetail = await legacyCall('get_item', { id: itemId });
		expect(parentDetail.data.components.map((c: any) => c.id)).toContain(componentId);
		expect(parentDetail.data.components.find((c: any) => c.id === componentId).quantity).toBe(8);

		// Quantity defaults to 1 and rejects invalid or null values.
		const defaultQty = await legacyCall('create_item', {
			name: 'Default Quantity Module',
			category: 'Networking'
		});
		expect(defaultQty.isError).toBe(false);
		expect(defaultQty.data.item.quantity).toBe(1);
		await legacyCall('delete_item', { id: defaultQty.data.item.id });

		const badQtyCreate = await legacyCall('create_item', {
			name: 'Bad Quantity',
			category: 'Server',
			quantity: 0
		});
		expect(badQtyCreate.isError).toBe(true);
		const badQtyNull = await legacyCall('update_item', { id: itemId, quantity: null });
		expect(badQtyNull.isError).toBe(true);
		const badQtyZero = await legacyCall('update_item', { id: itemId, quantity: 0 });
		expect(badQtyZero.isError).toBe(true);
		const badQtyFloat = await legacyCall('update_item', { id: itemId, quantity: 1.5 });
		expect(badQtyFloat.isError).toBe(true);
		const badQtyTooLarge = await legacyCall('update_item', { id: itemId, quantity: 1000000 });
		expect(badQtyTooLarge.isError).toBe(true);

		const blockedDelete = await legacyCall('delete_item', { id: itemId });
		expect(blockedDelete.isError).toBe(true);
		expect(blockedDelete.text).toContain('component');

		// Cycle via update_item is rejected.
		const cycle = await legacyCall('update_item', { id: itemId, installedIn: componentId });
		expect(cycle.isError).toBe(true);

		// Delete component, then parent.
		const deleteComponent = await legacyCall('delete_item', { id: componentId });
		expect(deleteComponent.isError).toBe(false);
		expect(deleteComponent.data.deleted).toBe(true);
		const deleteParent = await legacyCall('delete_item', { id: itemId });
		expect(deleteParent.isError).toBe(false);

		expect(listAllItems(db, emptyItemFilters()).some((i) => i.id === itemId)).toBe(false);
		expect(listLocations(db).map((l) => l.name)).toContain('Rack 1');
	});
});

describe('MCP handler (modern 2026-07-28 client)', () => {
	it('auto-negotiates the modern protocol era with the official client and calls tools', async () => {
		const db = getDb();
		createItem(db, input({ name: 'Modern Protocol Server' }));

		const client = new Client(
			{ name: 'racktrack-vitest', version: '1.0.0' },
			{ versionNegotiation: { mode: 'auto' } }
		);
		const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
			fetch: async (input, init) => {
				const request = input instanceof Request && !init ? input : new Request(input, init);
				return rackTrackMcpHandler.fetch(request);
			}
		});
		await client.connect(transport);
		try {
			expect(client.getProtocolEra()).toBe('modern');
			expect(client.getServerVersion()?.name).toBe('racktrack');
			const listed = await client.listTools();
			expect(listed.tools.map((tool) => tool.name)).toContain('create_item');
			expect(listed.tools.map((tool) => tool.name)).toContain('search_items');
			const result = await client.callTool({
				name: 'search_items',
				arguments: { query: 'modern protocol' }
			});
			const content = result.content as Array<{ type: string; text?: string }>;
			const data = JSON.parse(content[0].text ?? '{}');
			expect(data.totalMatches).toBe(1);
			expect(data.items[0].name).toBe('Modern Protocol Server');
			expect(data.items[0].quantity).toBe(1);
		} finally {
			await client.close();
		}
	});
});
