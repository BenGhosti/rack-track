import { json } from '@sveltejs/kit';
import { deleteConversation, getConversation } from '$lib/server/chat';
import { getDb } from '$lib/server/db';
import { logEvent } from '$lib/server/log';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params }) => {
	const conversation = getConversation(getDb(), params.id);
	if (!conversation) return json({ error: 'Conversation not found.' }, { status: 404 });
	return json(conversation);
};

export const DELETE: RequestHandler = ({ params, locals }) => {
	const deleted = deleteConversation(getDb(), locals.config, params.id);
	if (!deleted) return json({ error: 'Conversation not found.' }, { status: 404 });
	logEvent('ai.conversation.deleted', {
		conversationId: params.id,
		username: locals.user?.username ?? null,
		ip: locals.clientIp
	});
	return json({ ok: true });
};
