import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHAT_IMAGE_MAX_DIMENSION } from '../../src/lib/constants';
import type { AppConfig } from '../../src/lib/server/config';
import { parseConfig } from '../../src/lib/server/config';
import { closeDb, getDb } from '../../src/lib/server/db';
import { UserError } from '../../src/lib/server/errors';
import { normalizeItemIdInput } from '../../src/lib/scan-utils';
import { openAiMcpSession } from '../../src/lib/server/ai-mcp';
import {
	addUserMessage,
	createConversation,
	deleteConversation,
	getConversation,
	isAiEnabled,
	listConversations,
	setAiEnabled
} from '../../src/lib/server/chat';
import {
	chatImageFilePath,
	processChatImageDataUrl,
	readChatImageFile
} from '../../src/lib/server/chat-images';
import {
	createItem,
	emptyItemFilters,
	getItemDetail,
	listAllItems
} from '../../src/lib/server/items';
import type { ItemInput } from '../../src/lib/server/validation';
import {
	RATE_LIMIT_RULES,
	rateLimitKey,
	recordRateLimitFailure
} from '../../src/lib/server/rate-limit';
import { POST as chatPost } from '../../src/routes/api/chat/+server';
import { POST as confirmPost } from '../../src/routes/api/chat/confirm/+server';
import {
	DELETE as conversationDelete,
	GET as conversationGet
} from '../../src/routes/api/chat/conversations/[id]/+server';
import { GET as chatImageGet } from '../../src/routes/api/chat/images/[id]/+server';

let dir: string;
let providerServer: http.Server;
let providerRequests: Array<{ headers: http.IncomingHttpHeaders; body: any }>;
let providerResponder: (
	body: any
) => Promise<{ status?: number; body: unknown }> | { status?: number; body: unknown };

async function jpegDataUrl(width = 64, height = 48): Promise<string> {
	const buffer = await sharp({
		create: { width, height, channels: 3, background: { r: 20, g: 120, b: 200 } }
	})
		.jpeg()
		.toBuffer();
	return `data:image/jpeg;base64,${buffer.toString('base64')}`;
}

function parseNdjson(text: string): any[] {
	return text
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function postChat(config: AppConfig, body: unknown, clientIp = '203.0.113.10') {
	const request = new Request('http://localhost/api/chat', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	return chatPost({
		request,
		locals: { config, clientIp, user: { username: 'admin' } }
	} as any);
}

function postConfirm(config: AppConfig, body: unknown, clientIp = '203.0.113.10') {
	const request = new Request('http://localhost/api/chat/confirm', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	return confirmPost({
		request,
		locals: { config, clientIp, user: { username: 'admin' } }
	} as any);
}

function itemInput(overrides: Partial<ItemInput> = {}): ItemInput {
	return {
		name: 'Test Item',
		quantity: 1,
		categoryId: 'cat_server',
		status: 'stored',
		usageLocationId: null,
		storageLocationId: null,
		parentItemId: null,
		manufacturer: '',
		model: '',
		serialNumber: '',
		barcode: '',
		notes: '',
		...overrides
	};
}

beforeEach(async () => {
	closeDb();
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'racktrack-ai-'));
	process.env.DATA_DIR = dir;
	process.env.NODE_ENV = 'test';
	process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
	process.env.TRUSTED_PROXIES = '';

	providerRequests = [];
	providerResponder = () => ({
		body: { choices: [{ message: { role: 'assistant', content: 'ok' } }] }
	});
	providerServer = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
		req.on('end', async () => {
			try {
				const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
				providerRequests.push({ headers: req.headers, body });
				const result = await providerResponder(body);
				res.writeHead(result.status ?? 200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify(result.body));
			} catch (error) {
				res.writeHead(500, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ error: { message: String(error) } }));
			}
		});
	});
	await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
	const address = providerServer.address();
	const port = typeof address === 'object' && address ? address.port : 0;
	process.env.AI_API_URL = `http://127.0.0.1:${port}/v1`;
	process.env.AI_API_KEY = 'test-secret-key';
	process.env.AI_MODEL = 'test-model';
});

afterEach(async () => {
	closeDb();
	for (const key of ['DATA_DIR', 'AI_API_URL', 'AI_API_KEY', 'AI_MODEL']) {
		delete process.env[key];
	}
	await new Promise<void>((resolve) => providerServer.close(() => resolve()));
	fs.rmSync(dir, { recursive: true, force: true });
});

describe('AI configuration', () => {
	const base = {
		NODE_ENV: 'test',
		PUBLIC_ORIGIN: 'http://localhost:5173',
		TRUSTED_PROXIES: ''
	};

	it('normalizes base URLs, full endpoints, defaults and rejects unsafe URLs', () => {
		const empty = parseConfig({ ...base } as NodeJS.ProcessEnv);
		expect(empty.ai).toEqual({ apiUrl: null, model: null, apiKey: null, configured: false });

		const baseUrl = parseConfig({
			...base,
			AI_API_URL: 'https://api.example.com/v1',
			AI_API_KEY: ' secret '
		} as NodeJS.ProcessEnv);
		expect(baseUrl.ai).toEqual({
			apiUrl: 'https://api.example.com/v1/chat/completions',
			model: null,
			apiKey: 'secret',
			configured: true
		});

		const full = parseConfig({
			...base,
			AI_API_URL: 'https://api.example.com/v1/chat/completions#fragment',
			AI_MODEL: 'custom-model'
		} as NodeJS.ProcessEnv);
		expect(full.ai.apiUrl).toBe('https://api.example.com/v1/chat/completions');
		expect(full.ai.model).toBe('custom-model');

		const gemini = parseConfig({
			...base,
			AI_API_URL: 'https://generativelanguage.googleapis.com/v1beta/openai'
		} as NodeJS.ProcessEnv);
		expect(gemini.ai.apiUrl).toBe(
			'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
		);
		expect(gemini.ai.model).toBe('gemini-flash-lite-latest');

		const geminiCustom = parseConfig({
			...base,
			AI_API_URL: 'https://generativelanguage.googleapis.com/v1beta/openai',
			AI_MODEL: 'gemini-flash-latest'
		} as NodeJS.ProcessEnv);
		expect(geminiCustom.ai.model).toBe('gemini-flash-latest');

		expect(() =>
			parseConfig({ ...base, AI_API_URL: 'ftp://example.com' } as NodeJS.ProcessEnv)
		).toThrow(/http/);
		expect(() =>
			parseConfig({ ...base, AI_API_URL: 'https://user:pass@example.com' } as NodeJS.ProcessEnv)
		).toThrow(/credentials/);
		expect(() =>
			parseConfig({ ...base, AI_API_URL: 'not a url' } as NodeJS.ProcessEnv)
		).toThrow(/valid URL/);
	});
});

describe('Chat storage and images', () => {
	it('stores normalized chat photos, serves metadata and cleans up on delete', async () => {
		const config = parseConfig(process.env);
		const db = getDb();
		expect(isAiEnabled(db)).toBe(false);
		setAiEnabled(db, true);
		expect(isAiEnabled(db)).toBe(true);

		const conversation = createConversation(db, 'Photo chat');
		const user = await addUserMessage(db, config, conversation.id, 'Add this', [
			await jpegDataUrl(80, 60)
		]);
		expect(user.images).toHaveLength(1);
		const image = user.images[0];
		expect(image.width).toBe(80);
		expect(image.height).toBe(60);

		const filePath = chatImageFilePath(config, conversation.id, image.id);
		expect(fs.existsSync(filePath)).toBe(true);
		const stored = readChatImageFile(config, conversation.id, image.id);
		const meta = await sharp(stored).metadata();
		expect(meta.format).toBe('webp');
		expect(meta.width).toBe(80);
		expect(meta.height).toBe(60);

		const loaded = getConversation(db, conversation.id)!;
		expect(loaded.messages).toHaveLength(1);
		expect(loaded.messages[0].images[0].id).toBe(image.id);
		expect(listConversations(db)[0].title).toBe('Photo chat');

		await expect(
			addUserMessage(db, config, conversation.id, 'Bad image', [
				'data:image/svg+xml;base64,PHN2Zy8+'
			])
		).rejects.toBeInstanceOf(UserError);
		await expect(
			processChatImageDataUrl('data:image/jpeg;base64,not-base64!!')
		).rejects.toBeInstanceOf(UserError);

		expect(deleteConversation(db, config, conversation.id)).toBe(true);
		expect(fs.existsSync(filePath)).toBe(false);
		expect(fs.existsSync(path.dirname(filePath))).toBe(false);
		expect(getConversation(db, conversation.id)).toBeNull();
		expect(deleteConversation(db, config, conversation.id)).toBe(false);
	});

	it('retains high-resolution detail in chat photos for reading labels and serial numbers', async () => {
		const source = await sharp({
			create: { width: 3000, height: 1500, channels: 3, background: { r: 90, g: 110, b: 130 } }
		})
			.jpeg({ quality: 92 })
			.toBuffer();
		const processed = await processChatImageDataUrl(
			`data:image/jpeg;base64,${source.toString('base64')}`
		);
		expect(processed.width).toBe(CHAT_IMAGE_MAX_DIMENSION);
		expect(processed.height).toBe(CHAT_IMAGE_MAX_DIMENSION / 2);
		const meta = await sharp(processed.buffer).metadata();
		expect(meta.format).toBe('webp');
		expect(meta.width).toBe(CHAT_IMAGE_MAX_DIMENSION);
		expect(meta.height).toBe(CHAT_IMAGE_MAX_DIMENSION / 2);
	});
});

describe('In-process MCP for the assistant', () => {
	it('lists inventory tools, gates delete_item behind confirmation and executes allowed tools', async () => {
		const db = getDb();
		const session = await openAiMcpSession();
		try {
			const names = session.tools.map((tool) => tool.name);
			expect(names).toContain('create_item');
			expect(names).toContain('search_items');
			expect(names).toContain('create_location');
			expect(names).toContain('delete_item');

			const overview = await session.callTool('get_inventory_overview', {});
			expect(overview.isError).toBe(false);
			expect(JSON.parse(overview.text).totalItems).toBe(0);

			const created = await session.callTool('create_item', {
				name: 'MCP Delete Target',
				category: 'Storage',
				status: 'stored'
			});
			expect(created.isError).toBe(false);
			const itemId = normalizeItemIdInput(JSON.parse(created.text).item.id as string);
			expect(getItemDetail(db, itemId)).toBeTruthy();

			const blocked = await session.callTool('delete_item', { id: itemId });
			expect(blocked.isError).toBe(true);
			expect(blocked.text).toMatch(/confirmation/i);
			expect(getItemDetail(db, itemId)).toBeTruthy();

			const deleted = await session.callTool('delete_item', { id: itemId }, { confirmed: true });
			expect(deleted.isError).toBe(false);
			expect(getItemDetail(db, itemId)).toBeNull();
		} finally {
			await session.close();
		}
	});
});

describe('AI chat route', () => {
	it('attaches chat photos on instruction to created and existing items and keeps history', async () => {
		const config = parseConfig(process.env);
		const db = getDb();
		setAiEnabled(db, true);

		let createdItemId = '';
		let imagesRightAfterCreate = -1;

		const toolCall = (
			id: string,
			name: string,
			args: Record<string, unknown>,
			extraContent?: Record<string, unknown>
		) => ({
			body: {
				choices: [
					{
						message: {
							role: 'assistant',
							content: null,
							tool_calls: [
								{
									id,
									type: 'function',
									function: { name, arguments: JSON.stringify(args) },
									...(extraContent ? { extra_content: extraContent } : {})
								}
							]
						}
					}
				]
			}
		});
		const thoughtSignature = { google: { thought_signature: 'test-thought-signature' } };
		const finalReply = (content: string) => ({
			body: { choices: [{ message: { role: 'assistant', content } }] }
		});

		providerResponder = (body) => {
			const messages = body.messages as Array<Record<string, any>>;
			const toolResults = new Map<string, string>();
			for (const message of messages) {
				if (message.role === 'tool' && typeof message.tool_call_id === 'string') {
					toolResults.set(message.tool_call_id, String(message.content ?? ''));
				}
			}
			if (toolResults.has('call_create_1')) {
				createdItemId = normalizeItemIdInput(JSON.parse(toolResults.get('call_create_1')!).item.id);
				if (!toolResults.has('call_attach_1')) {
					imagesRightAfterCreate = getItemDetail(db, createdItemId)?.images.length ?? -1;
				}
			}
			const lastUser = [...messages].reverse().find((message) => message.role === 'user');
			const userText =
				typeof lastUser?.content === 'string'
					? lastUser.content
					: JSON.stringify(lastUser?.content ?? '');

			if (userText.includes('Add this drive from the photo')) {
				if (!toolResults.has('call_create_1')) {
					return toolCall(
						'call_create_1',
						'create_item',
						{
							name: 'Photo Drive',
							category: 'Storage',
							status: 'stored',
							manufacturer: 'Test',
							serialNumber: 'SN-4K7-9XQ2'
						},
						thoughtSignature
					);
				}
				if (!toolResults.has('call_attach_1')) {
					return toolCall('call_attach_1', 'attach_photos_to_item', {
						itemId: createdItemId
					});
				}
				return finalReply('Created Photo Drive and attached your photo.');
			}
			if (userText.includes('What did I just add?')) {
				if (!toolResults.has('call_search_1')) {
					return toolCall('call_search_1', 'search_items', { query: 'Photo Drive' });
				}
				return finalReply('Found Photo Drive in your inventory.');
			}
			if (userText.includes('Attach this second photo to it')) {
				if (!toolResults.has('call_attach_2')) {
					return toolCall('call_attach_2', 'attach_photos_to_item', {
						itemId: createdItemId.replaceAll('-', '').toLowerCase(),
						photoNumbers: [1]
					});
				}
				return finalReply('Attached the second photo to Photo Drive.');
			}
			return finalReply('ok');
		};

		const firstResponse = await postChat(config, {
			message: 'Add this drive from the photo',
			images: [await jpegDataUrl()]
		});
		expect(firstResponse.status).toBe(200);
		expect(firstResponse.headers.get('content-type')).toContain('application/x-ndjson');

		const firstEvents = parseNdjson(await firstResponse.text());
		const conversationEvent = firstEvents.find((event) => event.type === 'conversation');
		expect(conversationEvent.conversation.title).toBe('Add this drive from the photo');
		const toolEvents = firstEvents.filter((event) => event.type === 'tool');
		expect(toolEvents.map((event) => event.name)).toEqual([
			'create_item',
			'attach_photos_to_item'
		]);
		expect(toolEvents[0]).toMatchObject({ name: 'create_item', ok: true });
		expect(toolEvents[1]).toMatchObject({ name: 'attach_photos_to_item', ok: true });
		expect(toolEvents[1].summary).toContain('Attached 1 photo');
		const done = firstEvents.find((event) => event.type === 'done');
		expect(done.assistantMessage.content).toBe('Created Photo Drive and attached your photo.');
		expect(done.assistantMessage.toolActivity).toHaveLength(2);
		expect(done.assistantMessage.pendingConfirmations).toEqual([]);
		const conversationId = done.conversation.id;

		expect(imagesRightAfterCreate).toBe(0);
		expect(providerRequests).toHaveLength(3);
		expect(providerRequests[0].headers.authorization).toBe('Bearer test-secret-key');
		expect(providerRequests[0].body.model).toBe('test-model');
		const toolNames = providerRequests[0].body.tools.map((tool: any) => tool.function.name);
		expect(toolNames).toContain('create_item');
		expect(toolNames).toContain('attach_photos_to_item');
		expect(toolNames).toContain('delete_item');
		const systemPrompt = providerRequests[0].body.messages.find(
			(message: any) => message.role === 'system'
		).content as string;
		expect(systemPrompt).toContain('serialNumber');
		expect(systemPrompt).toMatch(/serial number/i);
		const createItemTool = providerRequests[0].body.tools.find(
			(tool: any) => tool.function.name === 'create_item'
		);
		expect(createItemTool.function.parameters.properties.serialNumber.description).toMatch(
			/serial number/i
		);
		const firstUserMessage = providerRequests[0].body.messages.find(
			(message: any) => message.role === 'user'
		);
		expect(Array.isArray(firstUserMessage.content)).toBe(true);
		expect(
			firstUserMessage.content.some(
				(part: any) =>
					part.type === 'image_url' && part.image_url.url.startsWith('data:image/webp;base64,')
			)
		).toBe(true);
		const createToolResult = providerRequests[1].body.messages.find(
			(message: any) => message.role === 'tool' && message.tool_call_id === 'call_create_1'
		);
		expect(createToolResult.content).not.toContain('automatically attached');
		const echoedAssistantCall = providerRequests[1].body.messages.find(
			(message: any) => message.role === 'assistant'
		);
		expect(echoedAssistantCall.tool_calls[0]).toMatchObject({
			id: 'call_create_1',
			type: 'function',
			function: { name: 'create_item' },
			extra_content: thoughtSignature
		});
		const attachToolResult = providerRequests[2].body.messages.find(
			(message: any) => message.role === 'tool' && message.tool_call_id === 'call_attach_1'
		);
		expect(JSON.parse(attachToolResult.content)).toMatchObject({ attached: 1, failed: 0 });

		const items = listAllItems(db, emptyItemFilters());
		const item = items.find((entry) => entry.name === 'Photo Drive');
		expect(item).toBeTruthy();
		const detail = getItemDetail(db, item!.id)!;
		expect(detail.serialNumber).toBe('SN-4K7-9XQ2');
		expect(detail.images).toHaveLength(1);
		expect(detail.images[0].isCover).toBe(true);
		expect(detail.images[0].width).toBe(64);
		expect(detail.images[0].height).toBe(48);

		const storedConversation = getConversation(db, conversationId)!;
		expect(storedConversation.messages).toHaveLength(2);
		expect(storedConversation.messages[0].images).toHaveLength(1);
		const chatImageId = storedConversation.messages[0].images[0].id;

		const imageResponse = await chatImageGet({
			params: { id: chatImageId },
			request: new Request(`http://localhost/api/chat/images/${chatImageId}`),
			locals: { config }
		} as any);
		expect(imageResponse.status).toBe(200);
		expect(imageResponse.headers.get('content-type')).toBe('image/webp');
		expect((await imageResponse.arrayBuffer()).byteLength).toBeGreaterThan(0);

		const getResponse = await conversationGet({ params: { id: conversationId } } as any);
		expect(getResponse.status).toBe(200);
		const fetched = (await getResponse.json()) as any;
		expect(fetched.messages).toHaveLength(2);

		// Follow-up turn: provider sees prior history with the photo and the assistant reply,
		// then performs a read-only MCP search and answers using its result.
		const secondResponse = await postChat(config, {
			conversationId,
			message: 'What did I just add?'
		});
		expect(secondResponse.status).toBe(200);
		const secondEvents = parseNdjson(await secondResponse.text());
		const secondDone = secondEvents.find((event) => event.type === 'done');
		expect(secondDone.assistantMessage.content).toBe('Found Photo Drive in your inventory.');
		expect(secondEvents.find((event) => event.type === 'tool')).toMatchObject({
			name: 'search_items',
			ok: true
		});

		expect(providerRequests).toHaveLength(5);
		const historyRequest = providerRequests[3].body;
		const userMessages = historyRequest.messages.filter((message: any) => message.role === 'user');
		expect(userMessages).toHaveLength(2);
		expect(
			userMessages[0].content.some(
				(part: any) =>
					part.type === 'image_url' && part.image_url.url.startsWith('data:image/webp;base64,')
			)
		).toBe(true);
		expect(
			historyRequest.messages.some(
				(message: any) =>
					message.role === 'assistant' &&
					message.content === 'Created Photo Drive and attached your photo.'
			)
		).toBe(true);
		const searchToolResult = providerRequests[4].body.messages.find(
			(message: any) => message.role === 'tool' && message.tool_call_id === 'call_search_1'
		);
		expect(searchToolResult.content).toContain('"totalMatches": 1');
		expect(searchToolResult.content).toContain('"serialNumber": "SN-4K7-9XQ2"');

		// Third turn: attach a new photo from a later message to the existing item.
		const thirdResponse = await postChat(config, {
			conversationId,
			message: 'Attach this second photo to it',
			images: [await jpegDataUrl(40, 30)]
		});
		expect(thirdResponse.status).toBe(200);
		const thirdEvents = parseNdjson(await thirdResponse.text());
		expect(thirdEvents.find((event) => event.type === 'tool')).toMatchObject({
			name: 'attach_photos_to_item',
			ok: true
		});
		const thirdDone = thirdEvents.find((event) => event.type === 'done');
		expect(thirdDone.assistantMessage.content).toBe('Attached the second photo to Photo Drive.');
		const updatedDetail = getItemDetail(db, item!.id)!;
		expect(updatedDetail.images).toHaveLength(2);
		expect(providerRequests).toHaveLength(7);
		const secondAttachResult = providerRequests[6].body.messages.find(
			(message: any) => message.role === 'tool' && message.tool_call_id === 'call_attach_2'
		);
		expect(JSON.parse(secondAttachResult.content)).toMatchObject({
			attached: 1,
			failed: 0,
			photos: [1]
		});
		expect(getConversation(db, conversationId)!.messages).toHaveLength(6);

		const deleteResponse = await conversationDelete({
			params: { id: conversationId },
			locals: { config, user: { username: 'admin' }, clientIp: '203.0.113.10' }
		} as any);
		expect(deleteResponse.status).toBe(200);
		expect(getConversation(db, conversationId)).toBeNull();
		expect(fs.existsSync(chatImageFilePath(config, conversationId, chatImageId))).toBe(false);
		// Attached item photos are independent copies and remain on the item.
		expect(getItemDetail(db, item!.id)!.images).toHaveLength(2);
	});

	it('deletes an item only after explicit confirmation and supports cancellation', async () => {
		const config = parseConfig(process.env);
		const db = getDb();
		setAiEnabled(db, true);
		const itemId = createItem(db, itemInput({ name: 'Old Server', categoryId: 'cat_server' }));
		const childId = createItem(
			db,
			itemInput({ name: 'Rack Rails', categoryId: 'cat_storage', parentItemId: null })
		);
		const parentId = createItem(db, itemInput({ name: 'Parent Item', categoryId: 'cat_server' }));
		createItem(db, itemInput({ name: 'Installed Child', parentItemId: parentId }));

		providerResponder = (body) => {
			const messages = body.messages as Array<Record<string, any>>;
			const lastUser = [...messages].reverse().find((message) => message.role === 'user');
			const text = typeof lastUser?.content === 'string' ? lastUser.content : '';
			const match = text.match(/Delete (.+)$/);
			if (!match) {
				return { body: { choices: [{ message: { role: 'assistant', content: 'ok' } }] } };
			}
			const name = match[1].trim();
			const targetId =
				name === 'Old Server' ? itemId : name === 'Parent Item' ? parentId : childId;
			return {
				body: {
					choices: [
						{
							message: {
								role: 'assistant',
								content: null,
								tool_calls: [
									{
										id: `call_delete_${name.replaceAll(' ', '_')}`,
										type: 'function',
										function: {
											name: 'delete_item',
											arguments: JSON.stringify({ id: targetId })
										}
									}
								]
							}
						}
					]
				}
			};
		};

		// First request: assistant asks for confirmation, nothing is deleted yet.
		const deleteTurn = await postChat(config, { message: 'Delete Old Server' });
		expect(deleteTurn.status).toBe(200);
		const deleteEvents = parseNdjson(await deleteTurn.text());
		const conversationEvent = deleteEvents.find((event) => event.type === 'conversation');
		const pauseDone = deleteEvents.find((event) => event.type === 'done');
		const conversationId = conversationEvent.conversation.id;
		expect(pauseDone.assistantMessage.content).toContain('Please confirm deleting');
		expect(pauseDone.assistantMessage.content).toContain('Old Server');
		expect(pauseDone.assistantMessage.pendingConfirmations).toHaveLength(1);
		expect(pauseDone.assistantMessage.pendingConfirmations[0].summary).toContain('Old Server');
		expect(getItemDetail(db, itemId)).toBeTruthy();
		const toolNames = providerRequests[0].body.tools.map((tool: any) => tool.function.name);
		expect(toolNames).toContain('delete_item');

		const loaded = getConversation(db, conversationId)!;
		expect(loaded.messages.at(-1)!.pendingConfirmations).toHaveLength(1);
		const cancelId = loaded.messages.at(-1)!.pendingConfirmations[0].id;

		const cancelResponse = await postConfirm(config, {
			confirmationId: cancelId,
			decision: 'cancel'
		});
		expect(cancelResponse.status).toBe(200);
		const cancelBody = (await cancelResponse.json()) as any;
		expect(cancelBody.confirmation).toEqual({ id: cancelId, status: 'cancelled' });
		expect(cancelBody.assistantMessage.content).toContain('cancelled');
		expect(getItemDetail(db, itemId)).toBeTruthy();
		expect(getConversation(db, conversationId)!.messages.at(-2)!.pendingConfirmations).toEqual([]);

		// Cancelling an already resolved confirmation is rejected.
		const repeatCancel = await postConfirm(config, {
			confirmationId: cancelId,
			decision: 'confirm'
		});
		expect(repeatCancel.status).toBe(409);

		// Second request: confirm deletes the item exactly once.
		const secondTurn = await postChat(config, {
			conversationId,
			message: 'Delete Old Server'
		});
		const secondEvents = parseNdjson(await secondTurn.text());
		const secondDone = secondEvents.find((event) => event.type === 'done');
		const confirmationId = secondDone.assistantMessage.pendingConfirmations[0].id;
		expect(getItemDetail(db, itemId)).toBeTruthy();

		const confirmResponse = await postConfirm(config, {
			confirmationId,
			decision: 'confirm'
		});
		expect(confirmResponse.status).toBe(200);
		const confirmBody = (await confirmResponse.json()) as any;
		expect(confirmBody.confirmation).toEqual({ id: confirmationId, status: 'confirmed' });
		expect(confirmBody.assistantMessage.content).toContain('Deleted “Old Server”');
		expect(confirmBody.assistantMessage.toolActivity[0]).toMatchObject({
			name: 'delete_item',
			ok: true
		});
		expect(getItemDetail(db, itemId)).toBeNull();
		expect(getItemDetail(db, childId)).toBeTruthy();
		const afterConfirm = getConversation(db, conversationId)!;
		expect(afterConfirm.messages.every((message) => message.pendingConfirmations.length === 0)).toBe(
			true
		);

		const repeatConfirm = await postConfirm(config, {
			confirmationId,
			decision: 'confirm'
		});
		expect(repeatConfirm.status).toBe(409);

		// Failed deletion (item still has installed components) is reported and resolves the prompt.
		const blockedTurn = await postChat(config, {
			conversationId,
			message: 'Delete Parent Item'
		});
		const blockedEvents = parseNdjson(await blockedTurn.text());
		const blockedDone = blockedEvents.find((event) => event.type === 'done');
		const blockedId = blockedDone.assistantMessage.pendingConfirmations[0].id;
		const blockedResponse = await postConfirm(config, {
			confirmationId: blockedId,
			decision: 'confirm'
		});
		expect(blockedResponse.status).toBe(200);
		const blockedBody = (await blockedResponse.json()) as any;
		expect(blockedBody.assistantMessage.content).toContain('Could not delete');
		expect(blockedBody.assistantMessage.toolActivity[0]).toMatchObject({
			name: 'delete_item',
			ok: false
		});
		expect(getItemDetail(db, parentId)).toBeTruthy();

		// Confirmation endpoint also validates body and unknown IDs.
		const badBody = await postConfirm(config, { confirmationId: '', decision: 'confirm' });
		expect(badBody.status).toBe(400);
		const missing = await postConfirm(config, {
			confirmationId: '00000000-0000-0000-0000-000000000000',
			decision: 'confirm'
		});
		expect(missing.status).toBe(404);
	});
	it('enforces configuration, enable state, validation, rate limits and safe provider errors', async () => {
		const config = parseConfig(process.env);
		const db = getDb();
		const disabledResponse = await postChat(config, { message: 'Hello' });
		expect(disabledResponse.status).toBe(403);

		setAiEnabled(db, true);
		const unconfigured = {
			...config,
			ai: { ...config.ai, configured: false, apiUrl: null }
		};
		const unconfiguredResponse = await postChat(unconfigured, { message: 'Hello' });
		expect(unconfiguredResponse.status).toBe(409);

		const invalidResponse = await postChat(config, { message: '   ' });
		expect(invalidResponse.status).toBe(400);
		expect(listConversations(db)).toHaveLength(0);

		const limitedIp = '198.51.100.9';
		const limitKey = rateLimitKey('aiChat', limitedIp);
		for (let i = 0; i < RATE_LIMIT_RULES.aiChat.max; i++) {
			recordRateLimitFailure(db, limitKey, RATE_LIMIT_RULES.aiChat);
		}
		const limitedResponse = await postChat(config, { message: 'Hello' }, limitedIp);
		expect(limitedResponse.status).toBe(429);
		expect(limitedResponse.headers.get('retry-after')).toBeTruthy();
		expect(providerRequests).toHaveLength(0);

		providerResponder = () => ({
			status: 401,
			body: { error: { message: 'Incorrect API key provided: test-secret-key' } }
		});
		const errorResponse = await postChat(config, { message: 'Hello' });
		expect(errorResponse.status).toBe(200);
		const events = parseNdjson(await errorResponse.text());
		const errorEvent = events.find((event) => event.type === 'error');
		expect(errorEvent.error).toMatch(/API key/i);
		expect(errorEvent.error).not.toContain('test-secret-key');
		expect(events.some((event) => event.type === 'done')).toBe(false);

		const conversationId = errorEvent.userMessage.conversationId;
		const conversation = getConversation(db, conversationId)!;
		expect(conversation.messages).toHaveLength(1);
		expect(conversation.messages[0].role).toBe('user');

		providerResponder = () => ({
			status: 400,
			body: [
				{
					error: {
						message:
							'Function call is missing a thought_signature in functionCall parts.'
					}
				}
			]
		});
		const badRequestResponse = await postChat(config, { message: 'Trigger 400' });
		expect(badRequestResponse.status).toBe(200);
		const badRequestEvents = parseNdjson(await badRequestResponse.text());
		const badRequestError = badRequestEvents.find((event) => event.type === 'error');
		expect(badRequestError.error).toContain('HTTP 400');
		expect(badRequestError.error).toContain('thought_signature');
	});

	it('retries the last failed user message without duplicating it or its photos', async () => {
		const config = parseConfig(process.env);
		const db = getDb();
		setAiEnabled(db, true);

		let attempts = 0;
		providerResponder = () => {
			attempts++;
			if (attempts === 1) {
				return { status: 503, body: { error: { message: 'Service unavailable' } } };
			}
			return { body: { choices: [{ message: { role: 'assistant', content: 'Recovered answer' } }] } };
		};

		const firstResponse = await postChat(config, {
			message: 'Retry this photo',
			images: [await jpegDataUrl()]
		});
		expect(firstResponse.status).toBe(200);
		const firstEvents = parseNdjson(await firstResponse.text());
		const firstError = firstEvents.find((event) => event.type === 'error');
		expect(firstError.error).toContain('HTTP 503');
		expect(firstError.error).toMatch(/temporarily unavailable/i);
		expect(firstEvents.some((event) => event.type === 'done')).toBe(false);
		const conversationId = firstError.userMessage.conversationId;
		expect(getConversation(db, conversationId)!.messages).toHaveLength(1);

		const retryResponse = await postChat(config, { conversationId, retry: true });
		expect(retryResponse.status).toBe(200);
		const retryEvents = parseNdjson(await retryResponse.text());
		const retryDone = retryEvents.find((event) => event.type === 'done');
		expect(retryDone.assistantMessage.content).toBe('Recovered answer');
		expect(retryDone.userMessage.id).toBe(firstError.userMessage.id);
		const stored = getConversation(db, conversationId)!;
		expect(stored.messages).toHaveLength(2);
		expect(stored.messages.map((message) => message.role)).toEqual(['user', 'assistant']);

		expect(providerRequests).toHaveLength(2);
		const retryRequest = providerRequests[1].body;
		const lastUser = [...retryRequest.messages].reverse().find((message: any) => message.role === 'user');
		expect(Array.isArray(lastUser.content)).toBe(true);
		expect(
			lastUser.content.some(
				(part: any) =>
					part.type === 'image_url' && part.image_url.url.startsWith('data:image/webp;base64,')
			)
		).toBe(true);

		const notRetryable = await postChat(config, { conversationId, retry: true });
		expect(notRetryable.status).toBe(409);
		const retryWithMessage = await postChat(config, {
			conversationId,
			retry: true,
			message: 'New text is not allowed'
		});
		expect(retryWithMessage.status).toBe(400);
		const retryWithoutConversation = await postChat(config, { retry: true });
		expect(retryWithoutConversation.status).toBe(400);
		const retryUnknownConversation = await postChat(config, {
			conversationId: 'does-not-exist',
			retry: true
		});
		expect(retryUnknownConversation.status).toBe(404);
	});
});
