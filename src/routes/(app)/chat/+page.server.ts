import { getConversation, isAiEnabled, listConversations } from '$lib/server/chat';
import { getDb } from '$lib/server/db';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url, locals }) => {
	const configured = locals.config.ai.configured;
	const db = getDb();
	const enabled = configured && isAiEnabled(db);

	if (!enabled) {
		return {
			aiConfigured: configured,
			aiEnabled: false,
			aiModel: locals.config.ai.model,
			conversations: [],
			activeConversation: null
		};
	}

	const conversations = listConversations(db);
	const requestedId = (url.searchParams.get('c') ?? '').trim();
	const activeConversation = requestedId ? getConversation(db, requestedId) : null;

	return {
		aiConfigured: true,
		aiEnabled: true,
		aiModel: locals.config.ai.model,
		conversations,
		activeConversation
	};
};
