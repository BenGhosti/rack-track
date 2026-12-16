import { getConfig } from '$lib/server/config';
import { ensureSetupToken } from '$lib/server/setup';

export function load() {
	// Ensures a token exists (and logs it) after a CLI auth reset.
	ensureSetupToken(getConfig());
	return {};
}
