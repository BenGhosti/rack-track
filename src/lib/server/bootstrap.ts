import { ensureDataDirs, getConfig } from './config';
import { closeDb, getDb } from './db';
import { logEvent } from './log';
import { ensureSetupToken } from './setup';

declare global {
	// eslint-disable-next-line no-var
	var __racktrackBootstrapped: boolean | undefined;
}

function registerShutdownHook(): void {
	const emitter = process as unknown as {
		once(event: string, listener: () => void): void;
	};
	emitter.once('racktrack:shutdown', () => {
		closeDb();
	});
}

/**
 * Runs once when the production/dev server boots: opens the database
 * (applying migrations) and rotates/creates the setup token if needed.
 */
export function bootstrapServer(): void {
	if (globalThis.__racktrackBootstrapped) return;
	globalThis.__racktrackBootstrapped = true;
	const config = getConfig();
	ensureDataDirs(config);
	getDb();
	registerShutdownHook();
	ensureSetupToken(config, { rotate: true });
	logEvent('server.started', {
		origin: config.publicOrigin,
		dataDir: config.dataDir,
		trustedProxies: config.trustedProxies.length,
		clientIpHeader: config.clientIpHeader
	});
}
