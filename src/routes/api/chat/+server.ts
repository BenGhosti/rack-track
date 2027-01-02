import { json } from '@sveltejs/kit';
import type { ChatMessage, ChatStreamEvent } from '$lib/chat-types';
import { MAX_CHAT_IMAGES_PER_MESSAGE } from '$lib/constants';
import { AiError, runAiChatTurn } from '$lib/server/ai';
import {
	addMessage,
	addUserMessage,
	cleanConversationTitle,
	createConversation,
	deleteConversation,
	getConversation,
	getConversationSummary,
	isAiEnabled,
	savePendingConfirmations
} from '$lib/server/chat';
import { getDb } from '$lib/server/db';
import { UserError } from '$lib/server/errors';
import { logEvent } from '$lib/server/log';
import { checkRateLimit, RATE_LIMIT_RULES, rateLimitKey, recordRateLimitFailure } from '$lib/server/rate-limit';
import type { RequestHandler } from './$types';

const MAX_CHAT_REQUEST_BYTES = 36 * 1024 * 1024;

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

	const contentLength = Number(request.headers.get('content-length') ?? '0');
	if (Number.isFinite(contentLength) && contentLength > MAX_CHAT_REQUEST_BYTES) {
		return json({ error: 'Request is too large.' }, { status: 413 });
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

	const retry = record.retry === true;
	if (record.retry !== undefined && typeof record.retry !== 'boolean') {
		return json({ error: 'Retry must be a boolean.' }, { status: 400 });
	}
	if (record.message !== undefined && typeof record.message !== 'string') {
		return json({ error: 'Message must be text.' }, { status: 400 });
	}
	const message = typeof record.message === 'string' ? record.message : '';

	const rawImages = record.images === undefined ? [] : record.images;
	if (!Array.isArray(rawImages) || rawImages.some((image) => typeof image !== 'string')) {
		return json({ error: 'Images must be an array of image data URLs.' }, { status: 400 });
	}
	const images = rawImages as string[];
	if (images.length > MAX_CHAT_IMAGES_PER_MESSAGE) {
		return json(
			{ error: `At most ${MAX_CHAT_IMAGES_PER_MESSAGE} photos can be attached per message.` },
			{ status: 400 }
		);
	}

	let conversationId = '';
	if (record.conversationId !== undefined && record.conversationId !== null) {
		if (typeof record.conversationId !== 'string' || record.conversationId.length > 64) {
			return json({ error: 'Invalid conversation ID.' }, { status: 400 });
		}
		conversationId = record.conversationId.trim();
	}
	if (retry) {
		if (!conversationId) {
			return json({ error: 'Conversation ID is required to retry.' }, { status: 400 });
		}
		if (message.trim() !== '') {
			return json({ error: 'Retry requests cannot include a new message.' }, { status: 400 });
		}
		if (images.length > 0) {
			return json({ error: 'Retry requests cannot include photos.' }, { status: 400 });
		}
	}
	if (conversationId && !getConversationSummary(db, conversationId)) {
		return json({ error: 'Conversation not found.' }, { status: 404 });
	}

	const limitKey = rateLimitKey('aiChat', locals.clientIp);
	const limit = checkRateLimit(db, limitKey);
	if (limit.blocked) {
		return json(
			{ error: `Too many AI requests. Try again in ${limit.retryAfterSec} seconds.` },
			{ status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } }
		);
	}

	let userMessage: ChatMessage;
	if (retry) {
		const conversation = getConversation(db, conversationId);
		const lastMessage = conversation?.messages.at(-1);
		if (!lastMessage || lastMessage.role !== 'user') {
			return json(
				{ error: 'The latest message cannot be retried because an answer already follows it.' },
				{ status: 409 }
			);
		}
		userMessage = lastMessage;
		recordRateLimitFailure(db, limitKey, RATE_LIMIT_RULES.aiChat);
	} else {
		let createdConversation = false;
		if (!conversationId) {
			const title = cleanConversationTitle(message, images.length > 0);
			conversationId = createConversation(db, title).id;
			createdConversation = true;
		}

		try {
			userMessage = await addUserMessage(db, config, conversationId, message, images);
		} catch (error) {
			if (createdConversation) deleteConversation(db, config, conversationId);
			if (error instanceof UserError) {
				return json({ error: error.message }, { status: 400 });
			}
			throw error;
		}

		recordRateLimitFailure(db, limitKey, RATE_LIMIT_RULES.aiChat);
	}

	const encoder = new TextEncoder();
	let closed = false;
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (event: ChatStreamEvent): void => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
				} catch {
					closed = true;
				}
			};

			try {
				const initialSummary = getConversationSummary(db, conversationId);
				if (initialSummary) send({ type: 'conversation', conversation: initialSummary });

				const result = await runAiChatTurn({
					db,
					config,
					conversationId,
					userMessage,
					signal: request.signal,
					onTool: (activity) => send({ type: 'tool', ...activity })
				});

				let assistantMessage = addMessage(db, conversationId, 'assistant', result.content, {
					toolActivity: result.toolActivity
				});
				if (result.pendingConfirmations.length > 0) {
					const pending = savePendingConfirmations(
						db,
						conversationId,
						assistantMessage.id,
						result.pendingConfirmations
					);
					assistantMessage = { ...assistantMessage, pendingConfirmations: pending };
				}
				const conversation = getConversationSummary(db, conversationId);
				if (!conversation) throw new Error('Conversation disappeared during chat turn');

				send({
					type: 'done',
					conversation,
					userMessage,
					assistantMessage
				});
				logEvent('ai.chat.completed', {
					conversationId,
					toolRounds: result.toolRounds,
					toolCalls: result.toolActivity.length,
					pendingConfirmations: result.pendingConfirmations.length,
					images: userMessage.images.length,
					username: locals.user?.username ?? null
				});
			} catch (error) {
				const code =
					error instanceof AiError
						? error.code
						: error instanceof UserError
							? 'user_error'
							: 'internal';
				const messageText =
					error instanceof AiError || error instanceof UserError
						? error.message
						: 'The AI assistant failed to answer. Please try again.';
				logEvent('ai.chat.failed', {
					conversationId,
					code,
					errorName: error instanceof Error ? error.name : 'unknown'
				});
				send({ type: 'error', error: messageText, userMessage });
			} finally {
				if (!closed) {
					closed = true;
					try {
						controller.close();
					} catch {
						// Stream may already be cancelled by the client.
					}
				}
			}
		}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'application/x-ndjson; charset=utf-8',
			'Cache-Control': 'no-store',
			'X-Accel-Buffering': 'no'
		}
	});
};
