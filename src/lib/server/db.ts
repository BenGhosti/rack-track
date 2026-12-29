import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { ensureDataDirs, getConfig, type AppConfig } from './config';

export type Db = Database.Database;

interface Migration {
	id: number;
	name: string;
	sql: string;
}

const SEED_TIME = '2026-01-01T00:00:00.000Z';

const migrations: Migration[] = [
	{
		id: 1,
		name: 'initial',
		sql: `
CREATE TABLE users (
	id TEXT PRIMARY KEY,
	username TEXT NOT NULL,
	username_norm TEXT NOT NULL UNIQUE,
	password_hash TEXT NOT NULL,
	totp_secret TEXT,
	totp_last_used_step INTEGER,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE recovery_codes (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	code_hash TEXT NOT NULL,
	used_at TEXT,
	created_at TEXT NOT NULL
);
CREATE INDEX recovery_codes_user_idx ON recovery_codes(user_id);

CREATE TABLE sessions (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	token_hash TEXT NOT NULL UNIQUE,
	created_at TEXT NOT NULL,
	last_seen_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	revoked_at TEXT,
	ip TEXT,
	user_agent TEXT
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE auth_challenges (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	token_hash TEXT NOT NULL UNIQUE,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	attempts INTEGER NOT NULL DEFAULT 0,
	consumed_at TEXT
);

CREATE TABLE setup_sessions (
	id TEXT PRIMARY KEY,
	token_hash TEXT NOT NULL UNIQUE,
	stage TEXT NOT NULL CHECK (stage IN ('token', 'totp')),
	username TEXT,
	username_norm TEXT,
	password_hash TEXT,
	totp_secret TEXT,
	attempts INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL
);

CREATE TABLE rate_limits (
	key TEXT PRIMARY KEY,
	count INTEGER NOT NULL,
	window_started_at INTEGER NOT NULL,
	blocked_until INTEGER
);

CREATE TABLE categories (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	name_norm TEXT NOT NULL UNIQUE,
	created_at TEXT NOT NULL
);

CREATE TABLE locations (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	name_norm TEXT NOT NULL,
	parent_id TEXT REFERENCES locations(id) ON DELETE RESTRICT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX locations_sibling_name_unique ON locations(COALESCE(parent_id, ''), name_norm);
CREATE INDEX locations_parent_idx ON locations(parent_id);

CREATE TABLE items (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	name_norm TEXT NOT NULL,
	category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
	status TEXT NOT NULL CHECK (status IN ('in_use', 'stored', 'defective', 'retired')),
	usage_location_id TEXT REFERENCES locations(id) ON DELETE RESTRICT,
	storage_location_id TEXT REFERENCES locations(id) ON DELETE RESTRICT,
	parent_item_id TEXT REFERENCES items(id) ON DELETE RESTRICT,
	manufacturer TEXT NOT NULL DEFAULT '',
	manufacturer_norm TEXT NOT NULL DEFAULT '',
	model TEXT NOT NULL DEFAULT '',
	model_norm TEXT NOT NULL DEFAULT '',
	serial_number TEXT NOT NULL DEFAULT '',
	serial_norm TEXT NOT NULL DEFAULT '',
	barcode TEXT NOT NULL DEFAULT '',
	barcode_norm TEXT NOT NULL DEFAULT '',
	notes TEXT NOT NULL DEFAULT '',
	notes_norm TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	CHECK (parent_item_id IS NULL OR parent_item_id <> id)
);
CREATE INDEX items_status_idx ON items(status);
CREATE INDEX items_category_idx ON items(category_id);
CREATE INDEX items_usage_location_idx ON items(usage_location_id);
CREATE INDEX items_storage_location_idx ON items(storage_location_id);
CREATE INDEX items_parent_idx ON items(parent_item_id);
CREATE INDEX items_barcode_idx ON items(barcode);
CREATE INDEX items_updated_idx ON items(updated_at);

CREATE TABLE item_images (
	id TEXT PRIMARY KEY,
	item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
	file_key TEXT NOT NULL,
	is_cover INTEGER NOT NULL DEFAULT 0 CHECK (is_cover IN (0, 1)),
	width INTEGER NOT NULL,
	height INTEGER NOT NULL,
	created_at TEXT NOT NULL
);
CREATE INDEX item_images_item_idx ON item_images(item_id);

CREATE TABLE app_state (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

INSERT INTO categories (id, name, name_norm, created_at) VALUES
	('cat_server', 'Server', 'server', '${SEED_TIME}'),
	('cat_networking', 'Networking', 'networking', '${SEED_TIME}'),
	('cat_storage', 'Storage', 'storage', '${SEED_TIME}'),
	('cat_pc_components', 'PC Components', 'pc components', '${SEED_TIME}'),
	('cat_cables', 'Cables & Accessories', 'cables & accessories', '${SEED_TIME}'),
	('cat_peripherals', 'Peripherals', 'peripherals', '${SEED_TIME}'),
	('cat_other', 'Other', 'other', '${SEED_TIME}');
`
	},
	{
		id: 2,
		name: 'mcp_api_keys',
		sql: `
CREATE TABLE api_keys (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	key_prefix TEXT NOT NULL,
	key_hash TEXT NOT NULL UNIQUE,
	created_at TEXT NOT NULL,
	last_used_at TEXT,
	last_used_ip TEXT,
	revoked_at TEXT
);
CREATE INDEX api_keys_revoked_idx ON api_keys(revoked_at);
`
	},
	{
		id: 3,
		name: 'item_quantity',
		sql: `
ALTER TABLE items ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1);
`
	},
	{
		id: 4,
		name: 'ai_chat',
		sql: `
CREATE TABLE chat_conversations (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX chat_conversations_updated_idx ON chat_conversations(updated_at);

CREATE TABLE chat_messages (
	id TEXT PRIMARY KEY,
	conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
	role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
	content TEXT NOT NULL DEFAULT '',
	tool_activity TEXT NOT NULL DEFAULT '[]',
	created_at TEXT NOT NULL
);
CREATE INDEX chat_messages_conversation_idx ON chat_messages(conversation_id, created_at);

CREATE TABLE chat_images (
	id TEXT PRIMARY KEY,
	conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
	message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
	file_key TEXT NOT NULL,
	mime_type TEXT NOT NULL,
	width INTEGER NOT NULL,
	height INTEGER NOT NULL,
	created_at TEXT NOT NULL
);
CREATE INDEX chat_images_message_idx ON chat_images(message_id);
CREATE INDEX chat_images_conversation_idx ON chat_images(conversation_id);
`
	},
	{
		id: 5,
		name: 'ai_confirmations',
		sql: `
CREATE TABLE chat_confirmations (
	id TEXT PRIMARY KEY,
	conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
	message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
	tool_name TEXT NOT NULL,
	tool_args TEXT NOT NULL,
	item_id TEXT NOT NULL,
	item_name TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'expired')),
	created_at TEXT NOT NULL,
	resolved_at TEXT
);
CREATE INDEX chat_confirmations_conversation_idx ON chat_confirmations(conversation_id, status);
CREATE INDEX chat_confirmations_message_idx ON chat_confirmations(message_id);
`
	}
];

function pruneBackups(backupsDir: string): void {
	try {
		const files = fs
			.readdirSync(backupsDir)
			.filter((file) => /^pre-migration-.*\.sqlite$/.test(file))
			.sort()
			.reverse();
		for (const file of files.slice(3)) {
			fs.rmSync(path.join(backupsDir, file), { force: true });
		}
	} catch {
		// Backup pruning must never block startup.
	}
}

function runMigrations(
	db: Db,
	dbPath: string,
	backupsDir: string | undefined,
	existedWithData: boolean
): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			applied_at TEXT NOT NULL
		);
	`);
	const applied = new Set(
		(db.prepare('SELECT id FROM schema_migrations').all() as Array<{ id: number }>).map((r) => r.id)
	);
	const pending = migrations.filter((migration) => !applied.has(migration.id));
	if (pending.length === 0) return;

	if (existedWithData && applied.size > 0 && backupsDir) {
		try {
			db.pragma('wal_checkpoint(TRUNCATE)');
			fs.mkdirSync(backupsDir, { recursive: true });
			const stamp = new Date().toISOString().replace(/[:.]/g, '-');
			const backupPath = path.join(backupsDir, `pre-migration-${stamp}.sqlite`);
			fs.copyFileSync(dbPath, backupPath);
			try {
				fs.chmodSync(backupPath, 0o600);
			} catch {
				// non-POSIX filesystem
			}
			pruneBackups(backupsDir);
		} catch (error) {
			console.error('[RackTrack] Pre-migration backup failed:', error);
		}
	}

	const insertMigration = db.prepare(
		'INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)'
	);
	for (const migration of pending) {
		const apply = db.transaction(() => {
			db.exec(migration.sql);
			insertMigration.run(migration.id, migration.name, new Date().toISOString());
		});
		apply();
	}
}

function restrictDatabaseFilePermissions(dbPath: string): void {
	// SQLite creates the database/WAL files with the process umask; enforce owner-only access.
	for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
		try {
			if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
		} catch {
			// non-POSIX filesystem
		}
	}
}

export function openDatabase(dbPath: string, backupsDir?: string): Db {
	fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
	try {
		fs.chmodSync(path.dirname(dbPath), 0o700);
	} catch {
		// non-POSIX filesystem
	}
	const existedWithData = fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
	const db = new Database(dbPath);
	db.pragma('journal_mode = WAL');
	db.pragma('foreign_keys = ON');
	db.pragma('busy_timeout = 5000');
	db.pragma('synchronous = NORMAL');
	runMigrations(db, dbPath, backupsDir, existedWithData);
	restrictDatabaseFilePermissions(dbPath);
	return db;
}

let singleton: { db: Db; dataDir: string } | null = null;

export function getDb(): Db {
	const config = getConfig();
	if (!singleton || singleton.dataDir !== config.dataDir) {
		if (singleton) {
			try {
				singleton.db.close();
			} catch {
				// ignore close errors on reconfiguration
			}
		}
		ensureDataDirs(config);
		singleton = {
			db: openDatabase(config.dbPath, config.backupsDir),
			dataDir: config.dataDir
		};
	}
	return singleton.db;
}

/** Close the singleton connection (used by tests and graceful shutdown). */
export function closeDb(): void {
	if (singleton) {
		try {
			singleton.db.pragma('wal_checkpoint(TRUNCATE)');
		} catch {
			// ignore
		}
		try {
			singleton.db.close();
		} catch {
			// ignore
		}
		singleton = null;
	}
}

export function nowIso(): string {
	return new Date().toISOString();
}
