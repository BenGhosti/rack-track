import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const dataDir = process.env.DATA_DIR || '/config';
const dbPath = path.join(dataDir, 'db', 'racktrack.sqlite');

if (!fs.existsSync(dbPath)) {
	console.error(`[RackTrack] No database found at ${dbPath}. Is DATA_DIR correct?`);
	process.exit(1);
}

const db = new Database(dbPath);
try {
	db.pragma('busy_timeout = 5000');
	db.pragma('foreign_keys = ON');
	db.transaction(() => {
		db.prepare('DELETE FROM recovery_codes').run();
		db.prepare('DELETE FROM auth_challenges').run();
		db.prepare('DELETE FROM sessions').run();
		db.prepare('DELETE FROM setup_sessions').run();
		db.prepare('DELETE FROM rate_limits').run();
		// API keys are not tied to a user row; revoke them all so old MCP credentials die with the reset.
		db.prepare('DELETE FROM api_keys').run();
		db.prepare('DELETE FROM users').run();
		db.prepare("DELETE FROM app_state WHERE key LIKE 'totp_reset_%'").run();
	})();
	db.pragma('wal_checkpoint(TRUNCATE)');
} catch (error) {
	console.error('[RackTrack] Auth reset failed:', error);
	process.exit(1);
} finally {
	db.close();
}

fs.rmSync(path.join(dataDir, 'setup-token'), { force: true });

console.log('============================================================');
console.log(' RackTrack admin credentials were reset.');
console.log(' - Admin account, TOTP, recovery codes, sessions and API keys removed');
console.log(' - Inventory items, locations, categories and photos are unchanged');
console.log(' Open RackTrack in your browser and check the container log');
console.log(' for a NEW setup token, then complete /setup again.');
console.log('============================================================');
