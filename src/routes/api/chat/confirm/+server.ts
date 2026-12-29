import { json } from '@sveltejs/kit';
import { formatItemId } from '$lib/scan-utils';
import { AI_CONFIRMATION_TTL_MS } from '$lib/constants';
import { openAiMcpSession } from '$lib/server/ai-mcp';
import {
	addMessage,
	getChatConfirmation,
	getConversationSummary,
	isAiEnabled,
	resolveChatConfirmation
} from '$lib/server/chat';
import { getDb } from '$lib/server/db';
import { logEvent } from '$lib/server/log';
import type { RequestHandler } from './$types';

function firstErrorLine(text: string): string {
	const line = text
		.split(/\r?\n/)
		.map((part) => part.trim())
		.find(Boolean);
	return (line ?? 'Deletion failed.').slice(0, 180);
}

export const POST: RequestHandler = async ({ request, locals }) => {
	const config = locals.config;
	if (!config.ai.configured) {
		return json(
			{ error: 'AI provider is not configured. Set AI_API_URL in the server environment.' },
			{ status: 409 }
		);
	}
	const db = getDb();
	if (!isAiEnabled(db)) {
		return json(
			{ error: 'The AI assistant is disabled. Enable it in Settings.' },
			{ status: 403 }
		);
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON body.' }, { status: 400 });
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return json({ error: 'Invalid request body.' }, { status: 400 });
	}
	const record = body as Record<string, unknown>;
	if (typeof record.confirmationId !== 'string' || !record.confirmationId.trim()) {
		return json({ error: 'Missing confirmation ID.' }, { status: 400 });
	}
	if (record.decision !== 'confirm' && record.decision !== 'cancel') {
		return json({ error: 'Decision must be confirm or cancel.' }, { status: 400 });
	}
	const decision = record.decision;
	const confirmationId = record.confirmationId.trim();

	const confirmation = getChatConfirmation(db, confirmationId);
	if (!confirmation) {
		return json({ error: 'Confirmation not found.' }, { status: 404 });
	}
	if (confirmation.status !== 'pending') {
		return json({ error: 'This confirmation has already been handled.' }, { status: 409 });
	}
	if (confirmation.toolName !== 'delete_item') {
		return json({ error: 'Unsupported confirmation.' }, { status: 400 });
	}
	if (!getConversationSummary(db, confirmation.conversationId)) {
		return json({ error: 'Conversation not found.' }, { status: 404 });
	}

	const itemLabel = `${confirmation.itemName} (${formatItemId(confirmation.itemId)})`;

	if (decision === 'cancel') {
		if (!resolveChatConfirmation(db, confirmation.id, 'cancelled')) {
			return json({ error: 'This confirmation has already been handled.' }, { status: 409 });
		}
		const assistantMessage = addMessage(
			db,
			confirmation.conversationId,
			'assistant',
			`Deletion of “${confirmation.itemName}” (${formatItemId(confirmation.itemId)}) was cancelled. No changes were made.`
		);
		logEvent('ai.delete.cancelled', {
			conversationId: confirmation.conversationId,
			itemId: formatItemId(confirmation.itemId),
			username: locals.user?.username ?? null
		});
		return json({
			confirmation: { id: confirmation.id, status: 'cancelled' },
			assistantMessage,
			conversation: getConversationSummary(db, confirmation.conversationId)
		});
	}

	const age = Date.now() - new Date(confirmation.createdAt).getTime();
	if (!Number.isFinite(age) || age > AI_CONFIRMATION_TTL_MS) {
		resolveChatConfirmation(db, confirmation.id, 'expired');
		return json(
			{ error: 'This confirmation has expired. Ask the assistant to request the deletion again.' },
			{ status: 409 }
		);
	}

	if (!resolveChatConfirmation(db, confirmation.id, 'confirmed')) {
		return json({ error: 'This confirmation has already been handled.' }, { status: 409 });
	}

	let args: Record<string, unknown> = {};
	try {
		const parsed = JSON.parse(confirmation.toolArgs) as unknown;
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			args = parsed as Record<string, unknown>;
		}
	} catch {
		args = { id: confirmation.itemId };
	}
	if (typeof args.id !== 'string') args.id = confirmation.itemId;

	let resultText = '';
	let isError = true;
	try {
		const session = await openAiMcpSession();
		try {
			const result = await session.callTool('delete_item', args, { confirmed: true });
			resultText = result.text;
			isError = result.isError;
		} finally {
			await session.close();
		}
	} catch (error) {
		logEvent('ai.delete.failed', {
			conversationId: confirmation.conversationId,
			itemId: formatItemId(confirmation.itemId),
			reason: error instanceof Error ? error.name : 'unknown'
		});
		resultText = 'Tool execution failed.';
		isError = true;
	}

	if (isError) {
		const errorLine = firstErrorLine(resultText);
		const assistantMessage = addMessage(
			db,
			confirmation.conversationId,
			'assistant',
			`Could not delete “${confirmation.itemName}” (${formatItemId(confirmation.itemId)}): ${errorLine}`,
			{ toolActivity: [{ name: 'delete_item', ok: false, summary: errorLine }] }
		);
		logEvent('ai.delete.failed', {
			conversationId: confirmation.conversationId,
			itemId: formatItemId(confirmation.itemId),
			username: locals.user?.username ?? null
		});
		return json({
			confirmation: { id: confirmation.id, status: 'confirmed' },
			assistantMessage,
			conversation: getConversationSummary(db, confirmation.conversationId)
		});
	}

	const assistantMessage = addMessage(
		db,
		confirmation.conversationId,
		'assistant',
		`Deleted “${confirmation.itemName}” (${formatItemId(confirmation.itemId)}) from your inventory.`,
		{ toolActivity: [{ name: 'delete_item', ok: true, summary: `Deleted ${itemLabel}` }] }
	);
	logEvent('ai.delete.confirmed', {
		conversationId: confirmation.conversationId,
		itemId: formatItemId(confirmation.itemId),
		username: locals.user?.username ?? null,
		ip: locals.clientIp
	});
	return json({
		confirmation: { id: confirmation.id, status: 'confirmed' },
		assistantMessage,
		conversation: getConversationSummary(db, confirmation.conversationId)
	});
};
