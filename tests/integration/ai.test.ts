import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../../src/lib/server/config';
import { parseConfig } from '../../src/lib/server/config';
import { closeDb, getDb } from '../../src/lib/server/db';
import { UserError } from '../../src/lib/server/errors';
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
	emptyItemFilters,
	getItemDetail,
	listAllItems
} from '../../src/lib/server/items';
import {
	RATE_LIMIT_RULES,
	rateLimitKey,
	recordRateLimitFailure
} from '../../src/lib/server/rate-limit';
import { POST as chatPost } from '../../src/routes/api/chat/+server';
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
		expect(gemini.ai.model).toBe('gemini-2.5-flash-lite');

		const geminiCustom = parseConfig({
			...base,
			AI_API_URL: 'https://generativelanguage.googleapis.com/v1beta/openai',
			AI_MODEL: 'gemini-2.5-flash'
		} as NodeJS.ProcessEnv);
		expect(geminiCustom.ai.model).toBe('gemini-2.5-flash');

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
});

describe('In-process MCP for the assistant', () => {
	it('lists inventory tools, hides delete_item and executes allowed tools', async () => {
		getDb();
		const session = await openAiMcpSession();
		try {
			const names = session.tools.map((tool) => tool.name);
			expect(names).toContain('create_item');
			expect(names).toContain('search_items');
			expect(names).toContain('create_location');
			expect(names).not.toContain('delete_item');

			const blocked = await session.callTool('delete_item', { id: 'AAAAAAAAAAAA' });
			expect(blocked.isError).toBe(true);
			expect(blocked.text).toMatch(/disabled/i);

			const overview = await session.callTool('get_inventory_overview', {});
			expect(overview.isError).toBe(false);
			expect(JSON.parse(overview.text).totalItems).toBe(0);
		} finally {
			await session.close();
		}
	});
});

describe('AI chat route', () => {
	it('streams tool activity, auto-attaches chat photos to created items and keeps history', async () => {
		const config = parseConfig(process.env);
		const db = getDb();
		setAiEnabled(db, true);

		let phase = 0;
		providerResponder = () => {
			const current = phase++;
			if (current === 0) {
				return {
					body: {
						choices: [
							{
								message: {
									role: 'assistant',
									content: null,
									tool_calls: [
										{
											id: 'call_1',
											type: 'function',
											function: {
												name: 'create_item',
												arguments: JSON.stringify({
													name: 'Photo Drive',
													category: 'Storage',
													status: 'stored',
													manufacturer: 'Test'
												})
											}
										}
									]
								}
							}
						]
					}
				};
			}
			if (current === 1) {
				return {
					body: {
						choices: [
							{
								message: {
									role: 'assistant',
									content: 'Created Photo Drive and attached your photo.'
								}
							}
						]
					}
				};
			}
			if (current === 2) {
				return {
					body: {
						choices: [
							{
								message: {
									role: 'assistant',
									content: null,
									tool_calls: [
										{
											id: 'call_2',
											type: 'function',
											function: {
												name: 'search_items',
												arguments: JSON.stringify({ query: 'Photo Drive' })
											}
										}
									]
								}
							}
						]
					}
				};
			}
			return {
				body: {
					choices: [
						{
							message: { role: 'assistant', content: 'Found Photo Drive in your inventory.' }
						}
					]
				}
			};
		};

		const dataUrl = await jpegDataUrl();
		const firstResponse = await postChat(config, {
			message: 'Add this drive from the photo',
			images: [dataUrl]
		});
		expect(firstResponse.status).toBe(200);
		expect(firstResponse.headers.get('content-type')).toContain('application/x-ndjson');

		const firstEvents = parseNdjson(await firstResponse.text());
		const conversationEvent = firstEvents.find((event) => event.type === 'conversation');
		expect(conversationEvent.conversation.title).toBe('Add this drive from the photo');
		const toolEvent = firstEvents.find((event) => event.type === 'tool');
		expect(toolEvent).toMatchObject({ name: 'create_item', ok: true });
		expect(toolEvent.summary).toContain('photo');
		const done = firstEvents.find((event) => event.type === 'done');
		expect(done.assistantMessage.content).toBe('Created Photo Drive and attached your photo.');
		expect(done.assistantMessage.toolActivity).toHaveLength(1);
		expect(done.assistantMessage.toolActivity[0].summary).toContain('1 photo attached');
		const conversationId = done.conversation.id;

		expect(providerRequests).toHaveLength(2);
		expect(providerRequests[0].headers.authorization).toBe('Bearer test-secret-key');
		expect(providerRequests[0].body.model).toBe('test-model');
		const toolNames = providerRequests[0].body.tools.map((tool: any) => tool.function.name);
		expect(toolNames).toContain('create_item');
		expect(toolNames).not.toContain('delete_item');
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
		const toolResultMessage = providerRequests[1].body.messages.find(
			(message: any) => message.role === 'tool'
		);
		expect(toolResultMessage.content).toContain('automatically attached');

		const items = listAllItems(db, emptyItemFilters());
		const item = items.find((entry) => entry.name === 'Photo Drive');
		expect(item).toBeTruthy();
		const detail = getItemDetail(db, item!.id)!;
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

		expect(providerRequests).toHaveLength(4);
		const historyRequest = providerRequests[2].body;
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
		const searchToolResult = providerRequests[3].body.messages.find(
			(message: any) => message.role === 'tool' && message.tool_call_id === 'call_2'
		);
		expect(searchToolResult.content).toContain('"totalMatches": 1');
		expect(listAllItems(db, emptyItemFilters()).filter((entry) => entry.name === 'Photo Drive')).toHaveLength(1);

		const deleteResponse = await conversationDelete({
			params: { id: conversationId },
			locals: { config, user: { username: 'admin' }, clientIp: '203.0.113.10' }
		} as any);
		expect(deleteResponse.status).toBe(200);
		expect(getConversation(db, conversationId)).toBeNull();
		expect(fs.existsSync(chatImageFilePath(config, conversationId, chatImageId))).toBe(false);
		// Auto-attached item photos are independent copies and remain on the item.
		expect(getItemDetail(db, item!.id)!.images).toHaveLength(1);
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
	});
});
