import { randomBytes } from 'node:crypto';
import { cleanText, normalizeSearchText } from '../scan-utils';
import { newUuid, sha256Hex } from './crypto';
import { getDb, nowIso, type Db } from './db';
import { UserError } from './errors';

export const API_KEY_PREFIX = 'rtk_';
export const MAX_API_KEY_NAME_LENGTH = 60;
export const MAX_ACTIVE_API_KEYS = 10;

export interface ApiKeyInfo {
	id: string;
	name: string;
	keyPrefix: string;
	createdAt: string;
	lastUsedAt: string | null;
	lastUsedIp: string | null;
}

interface ApiKeyRow {
	id: string;
	name: string;
	key_prefix: string;
	key_hash: string;
	created_at: string;
	last_used_at: string | null;
	last_used_ip: string | null;
	revoked_at: string | null;
}

function mapKey(row: ApiKeyRow): ApiKeyInfo {
	return {
		id: row.id,
		name: row.name,
		keyPrefix: row.key_prefix,
		createdAt: row.created_at,
		lastUsedAt: row.last_used_at,
		lastUsedIp: row.last_used_ip
	};
}

export function listApiKeys(db: Db = getDb()): ApiKeyInfo[] {
	const rows = db
		.prepare(
			`SELECT id, name, key_prefix, key_hash, created_at, last_used_at, last_used_ip, revoked_at
			 FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at DESC`
		)
		.all() as ApiKeyRow[];
	return rows.map(mapKey);
}

/** Create a new API key. The plaintext token is returned exactly once and never stored. */
export function createApiKey(
	db: Db = getDb(),
	nameInput: string = ''
): { key: ApiKeyInfo; token: string } {
	const cleaned = cleanText(nameInput).replace(/\s+/g, ' ').trim();
	if (cleaned.length > MAX_API_KEY_NAME_LENGTH) {
		throw new UserError(`Key name must be at most ${MAX_API_KEY_NAME_LENGTH} characters.`);
	}
	const name = cleaned || 'MCP client';

	const active = (
		db.prepare('SELECT COUNT(*) AS count FROM api_keys WHERE revoked_at IS NULL').get() as {
			count: number;
		}
	).count;
	if (active >= MAX_ACTIVE_API_KEYS) {
		throw new UserError(
			`At most ${MAX_ACTIVE_API_KEYS} active API keys are allowed. Revoke an unused key first.`
		);
	}

	const token = `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
	const id = newUuid();
	const now = nowIso();
	const keyPrefix = token.slice(0, 12);
	db.prepare(
		`INSERT INTO api_keys (id, name, key_prefix, key_hash, created_at)
		 VALUES (?, ?, ?, ?, ?)`
	).run(id, name, keyPrefix, sha256Hex(token), now);

	return {
		key: { id, name, keyPrefix, createdAt: now, lastUsedAt: null, lastUsedIp: null },
		token
	};
}

/** Revoke a key immediately. Returns false if the key does not exist or was already revoked. */
export function revokeApiKey(db: Db = getDb(), id: string): boolean {
	const result = db
		.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
		.run(nowIso(), id);
	return result.changes > 0;
}

/**
 * Validate an API key (Bearer token). Only a SHA-256 hash is stored, so a leaked
 * database does not reveal usable keys. Updates last-used metadata on success.
 */
export function authenticateApiKey(
	db: Db,
	token: string,
	ip: string = ''
): ApiKeyInfo | null {
	if (
		typeof token !== 'string' ||
		!token.startsWith(API_KEY_PREFIX) ||
		token.length < 20 ||
		token.length > 120
	) {
		return null;
	}
	const row = db
		.prepare('SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL')
		.get(sha256Hex(token)) as ApiKeyRow | undefined;
	if (!row) return null;

	const now = nowIso();
	const truncatedIp = ip.slice(0, 64);
	db.prepare('UPDATE api_keys SET last_used_at = ?, last_used_ip = ? WHERE id = ?').run(
		now,
		truncatedIp,
		row.id
	);
	return mapKey({ ...row, last_used_at: now, last_used_ip: truncatedIp });
}

/** Test/diagnostic helper: normalized key name (not used for auth). */
export function normalizeApiKeyName(name: string): string {
	return normalizeSearchText(name);
}
