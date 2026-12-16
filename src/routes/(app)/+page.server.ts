import { getDashboardData } from '$lib/server/items';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = () => {
	return { dashboard: getDashboardData() };
};
