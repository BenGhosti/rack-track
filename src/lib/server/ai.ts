import {
	AI_PROVIDER_TIMEOUT_MS,
	MAX_AI_TOOL_RESULT_CHARS,
	MAX_AI_TOOL_ROUNDS,
	MAX_CHAT_HISTORY_CHARS,
	MAX_CHAT_HISTORY_MESSAGES
} from '../constants';
import type { ChatMessage, ChatToolActivity } from '../chat-types';
import { formatItemId, normalizeItemIdInput } from '../scan-utils';
import { openAiMcpSession, type AiMcpTool } from './ai-mcp';
import type { PendingDeleteConfirmation } from './chat';
import { readChatImageFile } from './chat-images';
import type { AppConfig } from './config';
import type { Db } from './db';
import { UserError } from './errors';
import { saveItemImage } from './images';
import { getItemSummary } from './items';
import { logEvent } from './log';
import { newUuid } from './crypto';

const SYSTEM_PROMPT = `You are the built-in RackTrack inventory assistant.
RackTrack is a self-hosted hardware inventory. You can read and update inventory through the provided MCP tools.

Rules:
- Always reply in the same language as the user's latest message.
- Use the tools whenever the answer depends on inventory data. Never invent item IDs, locations, categories, counts, or item details.
- Use get_inventory_overview and list_locations before creating items when you need valid category names or location paths. Categories must already exist. Locations can be created with create_location when the user asks for a new one.
- Item IDs are 12-character codes displayed as XXXX-XXXX-XXXX. Only pass IDs returned by tools or explicitly provided by the user.
- You can see photos attached to the user's messages. Photos from the current message can be saved to an item only with the attach_photos_to_item tool (never claim photos are attached unless that tool succeeds).
- Read labels and nameplates in photos carefully. Store any visible serial number in the dedicated serialNumber field exactly as printed (preserve letters, digits and dashes), separate from manufacturer and model. Never invent or guess a serial number or unclear characters; if it is unreadable, leave serialNumber unset and tell the user. If the user provides a serial number, put it in serialNumber instead of notes.
- When the user asks to create an item from attached photo(s), inspect the photos, call create_item with the best details you can determine (including serialNumber when legible), then call attach_photos_to_item with the new item's ID to add the current message's photos. When the user asks to add photo(s) to an existing item, identify the item and call attach_photos_to_item with its ID. Pass photoNumbers (1-based) if the user refers to only some of the current photos. Do not attach photos when the user only asks a question about them or explicitly does not want them saved.
- You can delete items with delete_item, but RackTrack always asks the user to confirm first. Call delete_item only when the user clearly asks to remove an item. When you call it, the app pauses the turn and shows a confirmation prompt; do not call delete_item again in the same turn and never claim an item was deleted before the confirmation succeeds. Deletion fails while components are installed in the item; resolve those first or explain what is blocking it.
- Do not create duplicate items for the same request. If key details are missing (for example an unclear name or category), make reasonable assumptions when they are obvious from the photo or message; otherwise ask a short clarifying question.
- Be concise, practical and friendly. Summarize what you changed after using write tools.`;

const MAX_HISTORY_IMAGES = 6;
const MAX_ASSISTANT_CONTENT_CHARS = 100_000;

export class AiError extends Error {
	readonly code: string;
	readonly status: number;

	constructor(code: string, message: string, status = 502) {
		super(message);
		this.name = 'AiError';
		this.code = code;
		this.status = status;
	}
}

interface ProviderToolCall {
	id: string;
	name: string;
	arguments: string;
	/**
	 * Opaque provider-specific metadata such as Gemini's
	 * `extra_content.google.thought_signature`. Must be sent back unchanged on the
	 * assistant tool_calls entry in the next provider round.
	 */
	extraContent?: Record<string, unknown>;
}

interface ProviderAssistantMessage {
	content: string;
	toolCalls: ProviderToolCall[];
}

interface ProviderMessage {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string | Array<Record<string, unknown>> | null;
	tool_calls?: Array<{
		id: string;
		type: 'function';
		function: { name: string; arguments: string };
		extra_content?: Record<string, unknown>;
	}>;
	tool_call_id?: string;
}

function extractTextContent(content: unknown): string {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		return content
			.map((part) => {
				if (typeof part === 'string') return part;
				if (
					part &&
					typeof part === 'object' &&
					typeof (part as { text?: unknown }).text === 'string'
				) {
					return (part as { text: string }).text;
				}
				return '';
			})
			.join('');
	}
	return '';
}

function extractProviderErrorDetail(bodyText: string): string | null {
	try {
		const parsed = JSON.parse(bodyText) as unknown;
		const candidates = Array.isArray(parsed) ? parsed : [parsed];
		for (const candidate of candidates) {
			if (!candidate || typeof candidate !== 'object') continue;
			const record = candidate as { error?: unknown; message?: unknown };
			const nested = record.error;
			if (nested && typeof nested === 'object') {
				const message = (nested as { message?: unknown }).message;
				if (typeof message === 'string') return message;
			}
			if (typeof nested === 'string') return nested;
			if (typeof record.message === 'string') return record.message;
		}
	} catch {
		// Non-JSON error bodies are not echoed back to the client.
	}
	return null;
}

function providerHttpErrorMessage(
	status: number,
	bodyText: string,
	apiKey: string | null
): string {
	let message: string;
	if (status === 401 || status === 403) {
		message = `The AI provider rejected the server's API key (HTTP ${status}). Check AI_API_KEY in the server environment.`;
	} else if (status === 404) {
		message =
			'The AI provider endpoint or model was not found (HTTP 404). Check AI_API_URL and AI_MODEL.';
	} else if (status === 429) {
		message =
			'The AI provider rate limit or quota was reached (HTTP 429). Try again later or check your provider plan.';
	} else if (status === 503) {
		message =
			'The AI provider is temporarily unavailable (HTTP 503). Please try again in a moment.';
	} else if (status >= 500) {
		message = `The AI provider had a server error (HTTP ${status}). Please try again.`;
	} else {
		message = `The AI provider rejected the request (HTTP ${status}).`;
	}

	if (status === 400 || status === 404 || status === 422) {
		const detail = extractProviderErrorDetail(bodyText);
		if (detail) {
			let safe = detail.replace(/\s+/g, ' ').trim().slice(0, 300);
			if (apiKey && safe.includes(apiKey)) safe = safe.split(apiKey).join('[redacted]');
			if (safe) message += ` Provider response: ${safe}`;
		}
	}
	return message;
}

function parseProviderAssistantMessage(payload: unknown, round: number): ProviderAssistantMessage {
	if (!payload || typeof payload !== 'object') {
		throw new AiError(
			'provider_invalid_response',
			'The AI provider returned an unexpected response. Check AI_API_URL and AI_MODEL.'
		);
	}
	const choices = (payload as { choices?: unknown }).choices;
	if (!Array.isArray(choices) || choices.length === 0) {
		throw new AiError(
			'provider_invalid_response',
			'The AI provider returned no response choices. Check AI_API_URL and AI_MODEL.'
		);
	}
	const first = choices[0] as { message?: unknown };
	const message = first?.message;
	if (!message || typeof message !== 'object') {
		throw new AiError(
			'provider_invalid_response',
			'The AI provider returned an unexpected response. Check AI_API_URL and AI_MODEL.'
		);
	}
	const record = message as {
		content?: unknown;
		tool_calls?: unknown;
		function_call?: unknown;
	};
	const content = extractTextContent(record.content);
	const toolCalls: ProviderToolCall[] = [];

	if (Array.isArray(record.tool_calls)) {
		for (const rawCall of record.tool_calls) {
			if (!rawCall || typeof rawCall !== 'object') continue;
			const callRecord = rawCall as {
				id?: unknown;
				function?: { name?: unknown; arguments?: unknown };
				extra_content?: unknown;
			};
			const name = callRecord.function?.name;
			if (typeof name !== 'string' || !name.trim()) continue;
			const rawArgs = callRecord.function?.arguments;
			const argsText =
				typeof rawArgs === 'string'
					? rawArgs
					: rawArgs === null || rawArgs === undefined
						? ''
						: JSON.stringify(rawArgs);
			const id =
				typeof callRecord.id === 'string' && callRecord.id.trim()
					? callRecord.id.trim()
					: `call_${round}_${toolCalls.length}`;
			const extraContent =
				callRecord.extra_content &&
				typeof callRecord.extra_content === 'object' &&
				!Array.isArray(callRecord.extra_content)
					? (callRecord.extra_content as Record<string, unknown>)
					: undefined;
			toolCalls.push({ id, name: name.trim(), arguments: argsText, extraContent });
		}
	}

	// Older OpenAI-compatible providers may still use the legacy function_call shape.
	if (
		toolCalls.length === 0 &&
		record.function_call &&
		typeof record.function_call === 'object'
	) {
		const legacy = record.function_call as { name?: unknown; arguments?: unknown };
		if (typeof legacy.name === 'string' && legacy.name.trim()) {
			const rawArgs = legacy.arguments;
			toolCalls.push({
				id: `call_${round}_0`,
				name: legacy.name.trim(),
				arguments:
					typeof rawArgs === 'string'
						? rawArgs
						: rawArgs === null || rawArgs === undefined
							? ''
							: JSON.stringify(rawArgs)
			});
		}
	}

	return { content, toolCalls };
}

async function callProvider(
	config: AppConfig,
	messages: ProviderMessage[],
	tools: AiMcpTool[] | null,
	signal: AbortSignal | undefined,
	round: number
): Promise<ProviderAssistantMessage> {
	const apiUrl = config.ai.apiUrl;
	if (!apiUrl) {
		throw new AiError(
			'not_configured',
			'The AI provider is not configured. Set AI_API_URL in the server environment.'
		);
	}

	const body: Record<string, unknown> = { messages };
	if (config.ai.model) body.model = config.ai.model;
	if (tools) {
		body.tools = tools.map((tool) => ({
			type: 'function',
			function: {
				name: tool.name,
				description: tool.description,
				parameters: tool.inputSchema
			}
		}));
		body.tool_choice = 'auto';
	}

	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		Accept: 'application/json'
	};
	if (config.ai.apiKey) headers.Authorization = `Bearer ${config.ai.apiKey}`;

	const timeoutSignal = AbortSignal.timeout(AI_PROVIDER_TIMEOUT_MS);
	const requestSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;

	let response: Response;
	try {
		response = await fetch(apiUrl, {
			method: 'POST',
			headers,
			body: JSON.stringify(body),
			signal: requestSignal
		});
	} catch (error) {
		if (signal?.aborted) {
			throw new AiError('aborted', 'The request was cancelled.', 499);
		}
		if (
			timeoutSignal.aborted ||
			(error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
		) {
			throw new AiError(
				'provider_timeout',
				'The AI provider took too long to respond. Please try again.',
				504
			);
		}
		const causeCode =
			error instanceof Error && 'cause' in error
				? String((error as { cause?: { code?: unknown } }).cause?.code ?? '')
				: '';
		logEvent('ai.provider.request_failed', {
			reason: error instanceof Error ? error.name : 'unknown',
			causeCode: causeCode.slice(0, 60)
		});
		throw new AiError(
			'provider_unreachable',
			'Could not reach the AI provider. Check AI_API_URL and the server logs.'
		);
	}

	if (!response.ok) {
		let bodyText = '';
		try {
			bodyText = await response.text();
		} catch {
			bodyText = '';
		}
		logEvent('ai.provider.http_error', { status: response.status });
		const message = providerHttpErrorMessage(response.status, bodyText, config.ai.apiKey);
		throw new AiError('provider_http_error', message, 502);
	}

	let payload: unknown;
	try {
		payload = await response.json();
	} catch (error) {
		if (signal?.aborted) {
			throw new AiError('aborted', 'The request was cancelled.', 499);
		}
		if (timeoutSignal.aborted) {
			throw new AiError(
				'provider_timeout',
				'The AI provider took too long to respond. Please try again.',
				504
			);
		}
		throw new AiError(
			'provider_invalid_response',
			'The AI provider returned an unexpected response. Check AI_API_URL and AI_MODEL.'
		);
	}

	return parseProviderAssistantMessage(payload, round);
}

function toolArgsSummary(args: Record<string, unknown>, keys: string[]): string {
	for (const key of keys) {
		const value = args[key];
		if (typeof value === 'string' && value.trim()) return value.trim();
	}
	return '';
}

function firstErrorLine(text: string): string {
	const line = text
		.split(/\r?\n/)
		.map((part) => part.trim())
		.find(Boolean);
	return (line ?? 'Tool execution failed').slice(0, 180);
}

function summarizeToolActivity(
	name: string,
	args: Record<string, unknown>,
	resultText: string,
	isError: boolean
): ChatToolActivity {
	if (isError) {
		return { name, ok: false, summary: firstErrorLine(resultText) };
	}
	let data: Record<string, unknown> | null = null;
	try {
		const parsed = JSON.parse(resultText) as unknown;
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			data = parsed as Record<string, unknown>;
		}
	} catch {
		data = null;
	}

	let summary = `${name.replaceAll('_', ' ')} completed`;
	switch (name) {
		case 'get_inventory_overview': {
			const items = typeof data?.totalItems === 'number' ? data.totalItems : null;
			const units = typeof data?.totalQuantity === 'number' ? data.totalQuantity : null;
			if (items !== null && units !== null) {
				summary = `Read inventory overview (${items} item${items === 1 ? '' : 's'}, ${units} unit${units === 1 ? '' : 's'})`;
			} else {
				summary = 'Read inventory overview';
			}
			break;
		}
		case 'search_items': {
			const matches = typeof data?.totalMatches === 'number' ? data.totalMatches : null;
			const query = toolArgsSummary(args, ['query']);
			if (matches !== null) {
				summary = `Searched inventory${query ? ` for “${query.slice(0, 60)}”` : ''} (${matches} match${matches === 1 ? '' : 'es'})`;
			} else {
				summary = 'Searched inventory';
			}
			break;
		}
		case 'get_item': {
			const item = data?.name;
			const id = data?.id;
			if (typeof item === 'string' && typeof id === 'string') {
				summary = `Read ${item} (${id})`;
			} else {
				summary = `Read item ${toolArgsSummary(args, ['id'])}`.trim();
			}
			break;
		}
		case 'find_by_code': {
			const count = typeof data?.matchCount === 'number' ? data.matchCount : null;
			summary =
				count !== null
					? `Found ${count} item${count === 1 ? '' : 's'} by code`
					: 'Looked up code';
			break;
		}
		case 'list_locations': {
			const count = typeof data?.locationCount === 'number' ? data.locationCount : null;
			summary =
				count !== null
					? `Listed ${count} location${count === 1 ? '' : 's'}`
					: 'Listed locations';
			break;
		}
		case 'create_item': {
			const item = data?.item as { id?: unknown; name?: unknown } | undefined;
			if (item && typeof item.name === 'string' && typeof item.id === 'string') {
				summary = `Created ${item.name} (${item.id})`;
			} else {
				const createdName = toolArgsSummary(args, ['name']);
				summary = createdName ? `Created ${createdName}` : 'Created item';
			}
			break;
		}
		case 'update_item': {
			const item = data?.item as { id?: unknown; name?: unknown } | undefined;
			if (item && typeof item.name === 'string' && typeof item.id === 'string') {
				summary = `Updated ${item.name} (${item.id})`;
			} else {
				const id = toolArgsSummary(args, ['id']);
				summary = id ? `Updated item ${id}` : 'Updated item';
			}
			break;
		}
		case 'create_location': {
			const location = data?.location as { path?: unknown } | undefined;
			if (location && typeof location.path === 'string') {
				summary = `Created location ${location.path}`;
			} else {
				const createdName = toolArgsSummary(args, ['name']);
				summary = createdName ? `Created location ${createdName}` : 'Created location';
			}
			break;
		}
	}
	return { name, ok: true, summary: summary.slice(0, 300) };
}

function parseToolArguments(
	rawArgs: string
): { args: Record<string, unknown>; error: string | null } {
	if (!rawArgs.trim()) return { args: {}, error: null };
	try {
		const parsed = JSON.parse(rawArgs) as unknown;
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return { args: parsed as Record<string, unknown>, error: null };
		}
		return { args: {}, error: 'Tool arguments must be a JSON object.' };
	} catch {
		return { args: {}, error: 'The tool arguments were not valid JSON.' };
	}
}

const ATTACH_PHOTOS_TOOL: AiMcpTool = {
	name: 'attach_photos_to_item',
	description:
		"Attach photos from the user's current chat message to an existing inventory item. Use this after create_item or with an existing item's ID when the user wants the current photos stored in the item entry. Only photos from the current user message are available; an item can have at most 8 photos.",
	inputSchema: {
		type: 'object',
		properties: {
			itemId: {
				type: 'string',
				description: 'Target item ID (dashes optional).'
			},
			photoNumbers: {
				type: 'array',
				items: { type: 'integer', minimum: 1 },
				description:
					'Optional 1-based photo numbers from the current message (1 = first attached photo). Omit to attach all photos from the current message.'
			}
		},
		required: ['itemId'],
		additionalProperties: false
	}
};

async function executeAttachPhotosTool(
	db: Db,
	config: AppConfig,
	conversationId: string,
	args: Record<string, unknown>,
	imageBuffers: Array<Buffer | null>
): Promise<{ text: string; isError: boolean; activity: ChatToolActivity }> {
	const rawItemId = typeof args.itemId === 'string' ? args.itemId : '';
	const itemId = normalizeItemIdInput(rawItemId);
	const item = itemId ? getItemSummary(db, itemId) : null;
	if (!item) {
		const message = `Item "${rawItemId}" was not found. Use search_items to find a valid item ID.`;
		return {
			text: message,
			isError: true,
			activity: { name: 'attach_photos_to_item', ok: false, summary: 'Item not found' }
		};
	}
	if (imageBuffers.length === 0) {
		const message = 'The current user message has no attached photos to save.';
		return {
			text: message,
			isError: true,
			activity: { name: 'attach_photos_to_item', ok: false, summary: 'No photos in this message' }
		};
	}

	let selectedIndexes: number[];
	if (args.photoNumbers === undefined || args.photoNumbers === null) {
		selectedIndexes = imageBuffers.map((_, index) => index);
	} else if (
		Array.isArray(args.photoNumbers) &&
		args.photoNumbers.length > 0 &&
		args.photoNumbers.every(
			(value) =>
				typeof value === 'number' &&
				Number.isInteger(value) &&
				value >= 1 &&
				value <= imageBuffers.length
		)
	) {
		selectedIndexes = [...new Set(args.photoNumbers as number[])]
			.map((value) => value - 1)
			.sort((a, b) => a - b);
	} else {
		const message = `photoNumbers must be an array of photo numbers between 1 and ${imageBuffers.length}.`;
		return {
			text: message,
			isError: true,
			activity: { name: 'attach_photos_to_item', ok: false, summary: 'Invalid photo selection' }
		};
	}

	let attached = 0;
	const failures: Array<{ photo: number; error: string }> = [];
	for (const index of selectedIndexes) {
		const buffer = imageBuffers[index];
		if (!buffer) {
			failures.push({ photo: index + 1, error: 'Photo file is no longer available.' });
			continue;
		}
		try {
			await saveItemImage(db, config, itemId, buffer);
			attached++;
		} catch (error) {
			if (error instanceof UserError) {
				failures.push({ photo: index + 1, error: error.message });
			} else {
				logEvent('ai.item.photo_attach_failed', {
					conversationId,
					itemId: formatItemId(itemId),
					photo: index + 1,
					reason: error instanceof Error ? error.name : 'unknown'
				});
				failures.push({ photo: index + 1, error: 'Could not store the photo.' });
			}
		}
	}

	const label = `${item.name} (${formatItemId(itemId)})`;
	if (attached === 0) {
		const reason = failures[0]?.error ?? 'No photos could be attached.';
		return {
			text: JSON.stringify(
				{
					attached: 0,
					failed: failures.length,
					item: { id: formatItemId(itemId), name: item.name },
					failures
				},
				null,
				2
			),
			isError: true,
			activity: {
				name: 'attach_photos_to_item',
				ok: false,
				summary: `Could not attach photos to ${label}: ${reason}`.slice(0, 300)
			}
		};
	}
	logEvent('ai.item.photos_attached', {
		conversationId,
		itemId: formatItemId(itemId),
		attached,
		requested: selectedIndexes.length
	});
	return {
		text: JSON.stringify(
			{
				attached,
				failed: failures.length,
				item: { id: formatItemId(itemId), name: item.name },
				photos: selectedIndexes.map((index) => index + 1),
				failures
			},
			null,
			2
		),
		isError: false,
		activity: {
			name: 'attach_photos_to_item',
			ok: true,
			summary: `Attached ${attached} photo${attached === 1 ? '' : 's'} to ${label}${
				failures.length > 0 ? ` (${failures.length} failed)` : ''
			}`.slice(0, 300)
		}
	};
}

function loadImageBuffer(
	config: AppConfig,
	conversationId: string,
	imageId: string
): Buffer | null {
	try {
		return readChatImageFile(config, conversationId, imageId);
	} catch {
		return null;
	}
}

function loadImageDataUrl(
	config: AppConfig,
	conversationId: string,
	imageId: string
): string | null {
	const buffer = loadImageBuffer(config, conversationId, imageId);
	if (!buffer) return null;
	return `data:image/webp;base64,${buffer.toString('base64')}`;
}

function buildHistoryMessages(
	db: Db,
	config: AppConfig,
	conversationId: string
): ProviderMessage[] {
	const conversation = (
		db
			.prepare(
				`SELECT m.id, m.role, m.content
				 FROM chat_messages m
				 WHERE m.conversation_id = ?
				 ORDER BY m.created_at ASC, m.rowid ASC`
			)
			.all(conversationId) as Array<{ id: string; role: string; content: string }>
	).slice(-MAX_CHAT_HISTORY_MESSAGES);

	const selected: Array<{ row: { id: string; role: string; content: string }; imageIds: string[] }> =
		[];
	let totalChars = 0;
	let imageBudget = MAX_HISTORY_IMAGES;

	for (let i = conversation.length - 1; i >= 0; i--) {
		const row = conversation[i];
		const textLength = row.content.length;
		if (selected.length > 0 && totalChars + textLength > MAX_CHAT_HISTORY_CHARS) break;
		const imageIds: string[] = [];
		if (row.role === 'user' && imageBudget > 0) {
			const images = db
				.prepare(
					`SELECT id FROM chat_images WHERE message_id = ?
					 ORDER BY created_at ASC, rowid ASC`
				)
				.all(row.id) as Array<{ id: string }>;
			for (const image of images) {
				if (imageBudget <= 0) break;
				imageIds.push(image.id);
				imageBudget--;
			}
		}
		selected.push({ row, imageIds });
		totalChars += textLength;
	}
	selected.reverse();

	const messages: ProviderMessage[] = [{ role: 'system', content: SYSTEM_PROMPT }];
	for (const entry of selected) {
		const { row, imageIds } = entry;
		if (row.role === 'assistant') {
			if (!row.content.trim()) continue;
			messages.push({ role: 'assistant', content: row.content });
			continue;
		}

		const parts: Array<Record<string, unknown>> = [];
		if (row.content) parts.push({ type: 'text', text: row.content });
		for (const imageId of imageIds) {
			const dataUrl = loadImageDataUrl(config, conversationId, imageId);
			if (dataUrl) {
				parts.push({ type: 'image_url', image_url: { url: dataUrl } });
			}
		}
		if (parts.length === 0) {
			messages.push({
				role: 'user',
				content: '[The user sent an attachment that is no longer available.]'
			});
		} else if (parts.length === 1 && parts[0].type === 'text') {
			messages.push({ role: 'user', content: row.content });
		} else {
			messages.push({ role: 'user', content: parts });
		}
	}
	return messages;
}

function truncateToolResult(resultText: string): string {
	const text = resultText.trim() || '(no output)';
	if (text.length <= MAX_AI_TOOL_RESULT_CHARS) return text;
	return `${text.slice(0, MAX_AI_TOOL_RESULT_CHARS)}\n…[tool output truncated]`;
}



export interface RunAiChatTurnOptions {
	db: Db;
	config: AppConfig;
	conversationId: string;
	userMessage: ChatMessage;
	signal?: AbortSignal;
	onTool?: (activity: ChatToolActivity) => void;
}

export interface RunAiChatTurnResult {
	content: string;
	toolActivity: ChatToolActivity[];
	toolRounds: number;
	pendingConfirmations: PendingDeleteConfirmation[];
}

export async function runAiChatTurn(
	options: RunAiChatTurnOptions
): Promise<RunAiChatTurnResult> {
	const { db, config, conversationId, userMessage, signal, onTool } = options;
	const mcp = await openAiMcpSession();

	try {
		const messages = buildHistoryMessages(db, config, conversationId);
		// Keep positions aligned with the 1-based photo numbers shown in the chat UI.
		const currentImageBuffers: Array<Buffer | null> = userMessage.images.map((image) =>
			loadImageBuffer(config, conversationId, image.id)
		);
		const providerTools: AiMcpTool[] = [...mcp.tools, ATTACH_PHOTOS_TOOL];

		const toolActivity: ChatToolActivity[] = [];
		const pendingConfirmations: PendingDeleteConfirmation[] = [];
		let toolRounds = 0;

		for (let round = 0; round <= MAX_AI_TOOL_ROUNDS; round++) {
			const allowTools = round < MAX_AI_TOOL_ROUNDS;
			const assistant = await callProvider(
				config,
				messages,
				allowTools ? providerTools : null,
				signal,
				round
			);

			if (assistant.toolCalls.length === 0) {
				const content = assistant.content.trim().slice(0, MAX_ASSISTANT_CONTENT_CHARS);
				if (!content) {
					throw new AiError(
						'empty_response',
						'The AI provider returned an empty response. Please try again.'
					);
				}
				return { content, toolActivity, toolRounds, pendingConfirmations: [] };
			}

			if (!allowTools) {
				throw new AiError(
					'tool_loop',
					'The assistant tried to use too many tools. Please try a more specific request.',
					502
				);
			}

			toolRounds++;
			messages.push({
				role: 'assistant',
				content: assistant.content || null,
				tool_calls: assistant.toolCalls.map((call) => ({
					id: call.id,
					type: 'function',
					function: { name: call.name, arguments: call.arguments },
					...(call.extraContent ? { extra_content: call.extraContent } : {})
				}))
			});

			for (const call of assistant.toolCalls) {
				const parsedArgs = parseToolArguments(call.arguments);
				let args: Record<string, unknown> = {};

				if (parsedArgs.error) {
					logEvent('ai.tool.called', { conversationId, tool: call.name, ok: false });
					const activity = summarizeToolActivity(call.name, {}, parsedArgs.error, true);
					toolActivity.push(activity);
					onTool?.(activity);
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						content: truncateToolResult(parsedArgs.error)
					});
					continue;
				}

				args = parsedArgs.args;

				if (call.name === 'delete_item') {
					const rawId = typeof args.id === 'string' ? args.id : '';
					const itemId = normalizeItemIdInput(rawId);
					const item = itemId ? getItemSummary(db, itemId) : null;
					if (!item) {
						const errorText = `Item "${rawId}" was not found. Use search_items to find valid item IDs.`;
						logEvent('ai.tool.called', { conversationId, tool: call.name, ok: false });
						const activity = summarizeToolActivity(call.name, args, errorText, true);
						toolActivity.push(activity);
						onTool?.(activity);
						messages.push({
							role: 'tool',
							tool_call_id: call.id,
							content: truncateToolResult(errorText)
						});
						continue;
					}
					if (!pendingConfirmations.some((entry) => entry.itemId === itemId)) {
						pendingConfirmations.push({
							id: newUuid(),
							itemId,
							itemName: item.name,
							args: { id: itemId }
						});
					}
					logEvent('ai.delete.requested', {
						conversationId,
						itemId: formatItemId(itemId)
					});
					return {
						content: `Please confirm deleting “${item.name}” (${formatItemId(itemId)}). I will only remove it after you approve the deletion below.`,
						toolActivity,
						toolRounds,
						pendingConfirmations
					};
				}

				let resultText: string;
				let isError: boolean;
				let activity: ChatToolActivity | null = null;
				try {
					if (call.name === 'attach_photos_to_item') {
						const outcome = await executeAttachPhotosTool(
							db,
							config,
							conversationId,
							args,
							currentImageBuffers
						);
						resultText = outcome.text;
						isError = outcome.isError;
						activity = outcome.activity;
					} else {
						const toolResult = await mcp.callTool(call.name, args);
						resultText = toolResult.text;
						isError = toolResult.isError;
					}
				} catch (error) {
					logEvent('ai.tool.exception', {
						conversationId,
						tool: call.name,
						reason: error instanceof Error ? error.name : 'unknown'
					});
					resultText = 'Tool execution failed.';
					isError = true;
				}

				logEvent('ai.tool.called', {
					conversationId,
					tool: call.name,
					ok: !isError
				});

				if (!activity) {
					activity = summarizeToolActivity(call.name, args, resultText, isError);
				}
				toolActivity.push(activity);
				onTool?.(activity);

				messages.push({
					role: 'tool',
					tool_call_id: call.id,
					content: truncateToolResult(resultText)
				});
			}
		}

		throw new AiError(
			'tool_loop',
			'The assistant tried to use too many tools. Please try a more specific request.'
		);
	} finally {
		await mcp.close();
	}
}
