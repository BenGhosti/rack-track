import type {
	ChatConversation,
	ChatImageMeta,
	ChatMessage,
	ChatRole,
	ChatToolActivity,
	ConversationSummary
} from '../chat-types';
import { MAX_CHAT_IMAGES_PER_MESSAGE, MAX_CHAT_MESSAGE_LENGTH } from '../constants';
import type { AppConfig } from './config';
import { newUuid } from './crypto';
import { nowIso, type Db } from './db';
import { UserError } from './errors';
import {
	processChatImageDataUrl,
	removeChatImageFile,
	removeConversationImageDir,
	writeChatImageFile
} from './chat-images';

const AI_ENABLED_KEY = 'ai_enabled';
const MAX_CONVERSATION_TITLE_LENGTH = 70;
const MAX_TOOL_ACTIVITY_ITEMS = 50;
const MAX_TOOL_ACTIVITY_SUMMARY_LENGTH = 300;

interface ConversationRow {
	id: string;
	title: string;
	created_at: string;
	updated_at: string;
}

interface MessageRow {
	id: string;
	conversation_id: string;
	role: string;
	content: string;
	tool_activity: string;
	created_at: string;
}

interface ImageRow {
	id: string;
	conversation_id: string;
	message_id: string;
	file_key: string;
	mime_type: string;
	width: number;
	height: number;
	created_at: string;
}

function mapConversation(row: ConversationRow): ConversationSummary {
	return {
		id: row.id,
		title: row.title,
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

function sanitizeToolActivity(value: unknown): ChatToolActivity[] {
	if (!Array.isArray(value)) return [];
	const result: ChatToolActivity[] = [];
	for (const entry of value.slice(0, MAX_TOOL_ACTIVITY_ITEMS)) {
		if (typeof entry !== 'object' || entry === null) continue;
		const item = entry as Record<string, unknown>;
		if (typeof item.name !== 'string' || item.name.length === 0) continue;
		result.push({
			name: item.name.slice(0, 80),
			ok: item.ok !== false,
			summary: typeof item.summary === 'string' ? item.summary.slice(0, MAX_TOOL_ACTIVITY_SUMMARY_LENGTH) : ''
		});
	}
	return result;
}

function parseToolActivity(raw: string): ChatToolActivity[] {
	try {
		return sanitizeToolActivity(JSON.parse(raw));
	} catch {
		return [];
	}
}

function mapImage(row: Pick<ImageRow, 'id' | 'width' | 'height'>): ChatImageMeta {
	return { id: row.id, width: row.width, height: row.height };
}

function mapMessage(row: MessageRow, images: ChatImageMeta[]): ChatMessage {
	return {
		id: row.id,
		conversationId: row.conversation_id,
		role: row.role === 'assistant' ? 'assistant' : 'user',
		content: row.content,
		toolActivity: parseToolActivity(row.tool_activity),
		images,
		createdAt: row.created_at
	};
}

export function isAiEnabled(db: Db): boolean {
	const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(AI_ENABLED_KEY) as
		| { value: string }
		| undefined;
	return row?.value === 'true';
}

export function setAiEnabled(db: Db, enabled: boolean): void {
	db.prepare(
		`INSERT INTO app_state (key, value) VALUES (?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value`
	).run(AI_ENABLED_KEY, enabled ? 'true' : 'false');
}

export function cleanConversationTitle(input: string, hasImages = false): string {
	const cleaned = input
		.replace(/\s+/g, ' ')
		.replace(/[\u0000-\u001f\u007f]/g, '')
		.trim();
	if (!cleaned) return hasImages ? 'Photo item' : 'New chat';
	if (cleaned.length <= MAX_CONVERSATION_TITLE_LENGTH) return cleaned;
	return `${cleaned.slice(0, MAX_CONVERSATION_TITLE_LENGTH - 1).trimEnd()}…`;
}

export function listConversations(db: Db, limit = 50): ConversationSummary[] {
	const rows = db
		.prepare(
			`SELECT id, title, created_at, updated_at
			 FROM chat_conversations
			 ORDER BY updated_at DESC, id DESC
			 LIMIT ?`
		)
		.all(Math.max(1, Math.min(limit, 200))) as ConversationRow[];
	return rows.map(mapConversation);
}

export function getConversationSummary(db: Db, id: string): ConversationSummary | null {
	const row = db
		.prepare('SELECT id, title, created_at, updated_at FROM chat_conversations WHERE id = ?')
		.get(id) as ConversationRow | undefined;
	return row ? mapConversation(row) : null;
}

export function getConversation(db: Db, id: string): ChatConversation | null {
	const conversation = getConversationSummary(db, id);
	if (!conversation) return null;

	const messageRows = db
		.prepare(
			`SELECT id, conversation_id, role, content, tool_activity, created_at
			 FROM chat_messages
			 WHERE conversation_id = ?
			 ORDER BY created_at ASC, rowid ASC`
		)
		.all(id) as MessageRow[];
	const imageRows = db
		.prepare(
			`SELECT id, conversation_id, message_id, file_key, mime_type, width, height, created_at
			 FROM chat_images
			 WHERE conversation_id = ?
			 ORDER BY created_at ASC, rowid ASC`
		)
		.all(id) as ImageRow[];
	const imagesByMessage = new Map<string, ChatImageMeta[]>();
	for (const image of imageRows) {
		const list = imagesByMessage.get(image.message_id) ?? [];
		list.push(mapImage(image));
		imagesByMessage.set(image.message_id, list);
	}

	return {
		...conversation,
		messages: messageRows.map((row) => mapMessage(row, imagesByMessage.get(row.id) ?? []))
	};
}

export function createConversation(db: Db, title = 'New chat'): ConversationSummary {
	const id = newUuid();
	const now = nowIso();
	const safeTitle = cleanConversationTitle(title).slice(0, MAX_CONVERSATION_TITLE_LENGTH);
	db.prepare(
		'INSERT INTO chat_conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)'
	).run(id, safeTitle, now, now);
	return { id, title: safeTitle, createdAt: now, updatedAt: now };
}

export interface NewChatMessageOptions {
	toolActivity?: ChatToolActivity[];
	images?: Array<{ id: string; fileKey: string; mimeType: string; width: number; height: number }>;
}

export function addMessage(
	db: Db,
	conversationId: string,
	role: ChatRole,
	content: string,
	options: NewChatMessageOptions = {}
): ChatMessage {
	const id = newUuid();
	const now = nowIso();
	const images = options.images ?? [];
	const toolActivity = sanitizeToolActivity(options.toolActivity ?? []);
	const insert = db.transaction(() => {
		const existing = db.prepare('SELECT 1 AS ok FROM chat_conversations WHERE id = ?').get(conversationId);
		if (!existing) throw new UserError('Conversation not found.');
		db.prepare(
			`INSERT INTO chat_messages (id, conversation_id, role, content, tool_activity, created_at)
			 VALUES (?, ?, ?, ?, ?, ?)`
		).run(id, conversationId, role, content, JSON.stringify(toolActivity), now);
		for (const image of images) {
			db.prepare(
				`INSERT INTO chat_images (id, conversation_id, message_id, file_key, mime_type, width, height, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
			).run(
				image.id,
				conversationId,
				id,
				image.fileKey,
				image.mimeType,
				image.width,
				image.height,
				now
			);
		}
		db.prepare('UPDATE chat_conversations SET updated_at = ? WHERE id = ?').run(now, conversationId);
	});
	insert();
	return {
		id,
		conversationId,
		role,
		content,
		toolActivity,
		images: images.map((image) => ({ id: image.id, width: image.width, height: image.height })),
		createdAt: now
	};
}

export async function addUserMessage(
	db: Db,
	config: AppConfig,
	conversationId: string,
	contentInput: string,
	imageDataUrls: string[] = []
): Promise<ChatMessage> {
	if (!getConversationSummary(db, conversationId)) {
		throw new UserError('Conversation not found.');
	}
	const content = contentInput.trim();
	if (content.length > MAX_CHAT_MESSAGE_LENGTH) {
		throw new UserError(`Message is too long (maximum ${MAX_CHAT_MESSAGE_LENGTH} characters).`);
	}
	if (imageDataUrls.length > MAX_CHAT_IMAGES_PER_MESSAGE) {
		throw new UserError(`At most ${MAX_CHAT_IMAGES_PER_MESSAGE} photos can be attached per message.`);
	}
	if (!content && imageDataUrls.length === 0) {
		throw new UserError('Write a message or attach a photo.');
	}

	// Validate and normalize every photo before writing anything to disk.
	const processed = [];
	for (const dataUrl of imageDataUrls) {
		const image = await processChatImageDataUrl(dataUrl);
		processed.push({ id: newUuid(), ...image });
	}

	const written: string[] = [];
	try {
		for (const image of processed) {
			writeChatImageFile(config, conversationId, image.id, image.buffer);
			written.push(image.id);
		}
		return addMessage(db, conversationId, 'user', content, {
			images: processed.map((image) => ({
				id: image.id,
				fileKey: image.id,
				mimeType: 'image/webp',
				width: image.width,
				height: image.height
			}))
		});
	} catch (error) {
		for (const imageId of written) removeChatImageFile(config, conversationId, imageId);
		throw error;
	}
}

export function deleteConversation(db: Db, config: AppConfig, id: string): boolean {
	const result = db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(id);
	if (result.changes === 0) return false;
	removeConversationImageDir(config, id);
	return true;
}

export function getChatImageRecord(
	db: Db,
	imageId: string
): { id: string; conversationId: string; width: number; height: number } | null {
	const row = db
		.prepare('SELECT id, conversation_id, width, height FROM chat_images WHERE id = ?')
		.get(imageId) as
		| { id: string; conversation_id: string; width: number; height: number }
		| undefined;
	if (!row) return null;
	return { id: row.id, conversationId: row.conversation_id, width: row.width, height: row.height };
}
