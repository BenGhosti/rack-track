import { isAiEnabled } from '$lib/server/chat';
import { getDb } from '$lib/server/db';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals }) => {
	return {
		user: locals.user,
		aiEnabled: locals.config.ai.configured && isAiEnabled(getDb())
	};
};
