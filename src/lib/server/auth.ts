import {
	generateRecoveryCodes,
	hashPassword,
	newUuid,
	normalizeRecoveryCode,
	randomToken,
	sha256Hex,
	verifyDummyPassword,
	verifyPassword,
	verifyRecoveryCodeHash
} from './crypto';
import { getDb, nowIso, type Db } from './db';
import {
	CHALLENGE_MAX_AGE_SEC,
	SESSION_MAX_AGE_SEC,
	SESSION_RENEW_AFTER_MS
} from './session-cookies';
import { normalizeSearchText } from '../scan-utils';
import { verifyTotpCode } from './totp';

export interface AuthUser {
	id: string;
	username: string;
}

export interface UserRecord extends AuthUser {
	usernameNorm: string;
	passwordHash: string;
	totpSecret: string | null;
	totpLastUsedStep: number | null;
	createdAt: string;
	updatedAt: string;
}

interface UserDbRow {
	id: string;
	username: string;
	username_norm: string;
	password_hash: string;
	totp_secret: string | null;
	totp_last_used_step: number | null;
	created_at: string;
	updated_at: string;
}

function mapUser(row: UserDbRow): UserRecord {
	return {
		id: row.id,
		username: row.username,
		usernameNorm: row.username_norm,
		passwordHash: row.password_hash,
		totpSecret: row.totp_secret,
		totpLastUsedStep: row.totp_last_used_step,
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

export function toAuthUser(user: Pick<UserRecord, 'id' | 'username'>): AuthUser {
	return { id: user.id, username: user.username };
}

export function getAdminRecord(db: Db = getDb()): UserRecord | null {
	const row = db.prepare('SELECT * FROM users ORDER BY created_at ASC LIMIT 1').get() as
		| UserDbRow
		| undefined;
	return row ? mapUser(row) : null;
}

export function getUserById(db: Db, id: string): UserRecord | null {
	const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserDbRow | undefined;
	return row ? mapUser(row) : null;
}

export function getUserByUsername(db: Db, usernameInput: string): UserRecord | null {
	const norm = normalizeSearchText(usernameInput);
	if (!norm) return null;
	const row = db.prepare('SELECT * FROM users WHERE username_norm = ?').get(norm) as
		| UserDbRow
		| undefined;
	return row ? mapUser(row) : null;
}

export function isSetupComplete(db: Db = getDb()): boolean {
	const row = db.prepare('SELECT 1 AS ok FROM users WHERE totp_secret IS NOT NULL LIMIT 1').get() as
		| { ok: number }
		| undefined;
	return Boolean(row);
}

export async function verifyPasswordStep(
	db: Db,
	usernameInput: string,
	password: string
): Promise<UserRecord | null> {
	const user = getUserByUsername(db, usernameInput);
	if (!user) {
		await verifyDummyPassword(password);
		return null;
	}
	const ok = await verifyPassword(user.passwordHash, password);
	return ok ? user : null;
}

/** Create a new pending 2FA challenge after a correct password. */
export function createAuthChallenge(
	db: Db,
	userId: string
): { token: string; id: string; expiresAt: string } {
	const id = newUuid();
	const token = randomToken(32);
	const now = Date.now();
	const expiresAt = new Date(now + CHALLENGE_MAX_AGE_SEC * 1000).toISOString();
	db.prepare(
		`INSERT INTO auth_challenges (id, user_id, token_hash, created_at, expires_at, attempts)
		 VALUES (?, ?, ?, ?, ?, 0)`
	).run(id, userId, sha256Hex(token), new Date(now).toISOString(), expiresAt);
	return { token, id, expiresAt };
}

export interface ChallengeRecord {
	id: string;
	userId: string;
	attempts: number;
	expiresAt: string;
}

export function getAuthChallenge(db: Db, token: string | undefined): ChallengeRecord | null {
	if (!token) return null;
	const now = nowIso();
	const row = db
		.prepare(
			`SELECT id, user_id, attempts, expires_at FROM auth_challenges
			 WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ? AND attempts < 5`
		)
		.get(sha256Hex(token), now) as
		| { id: string; user_id: string; attempts: number; expires_at: string }
		| undefined;
	if (!row) return null;
	return { id: row.id, userId: row.user_id, attempts: row.attempts, expiresAt: row.expires_at };
}

export function recordChallengeFailure(db: Db, challengeId: string, maxAttempts = 5): void {
	const now = nowIso();
	db.prepare(
		`UPDATE auth_challenges
		 SET attempts = attempts + 1,
		     consumed_at = CASE WHEN attempts + 1 >= ? THEN ? ELSE consumed_at END
		 WHERE id = ?`
	).run(maxAttempts, now, challengeId);
}

export function consumeChallenge(db: Db, challengeId: string): void {
	db.prepare('UPDATE auth_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL').run(
		nowIso(),
		challengeId
	);
}

export function verifyUserTotp(
	db: Db,
	user: Pick<UserRecord, 'id' | 'username' | 'totpSecret' | 'totpLastUsedStep'>,
	token: string,
	options: { now?: number; enforceReplay?: boolean } = {}
): { ok: boolean; reason?: 'invalid' | 'replay' } {
	if (!user.totpSecret) return { ok: false, reason: 'invalid' };
	const now = options.now ?? Date.now();
	const result = verifyTotpCode(user.totpSecret, user.username, token, now, 1);
	if (!result.valid || result.step === null) return { ok: false, reason: 'invalid' };
	if (options.enforceReplay !== false) {
		// Atomic compare-and-set prevents two concurrent requests from accepting the same time step.
		const update = db
			.prepare(
				`UPDATE users SET totp_last_used_step = ?, updated_at = ?
				 WHERE id = ? AND (totp_last_used_step IS NULL OR totp_last_used_step < ?)`
			)
			.run(result.step, new Date(now).toISOString(), user.id, result.step);
		if (update.changes !== 1) return { ok: false, reason: 'replay' };
	}
	return { ok: true };
}

export async function verifyUserRecoveryCode(
	db: Db,
	userId: string,
	input: string
): Promise<boolean> {
	const normalized = normalizeRecoveryCode(input);
	if (normalized.length !== 12) return false;
	const rows = db
		.prepare('SELECT id, code_hash FROM recovery_codes WHERE user_id = ? AND used_at IS NULL')
		.all(userId) as Array<{ id: number; code_hash: string }>;
	for (const row of rows) {
		if (await verifyRecoveryCodeHash(row.code_hash, normalized)) {
			const result = db
				.prepare('UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL')
				.run(nowIso(), row.id);
			return result.changes === 1;
		}
	}
	return false;
}

export function createSession(
	db: Db,
	userId: string,
	ip: string,
	userAgent: string
): { token: string; id: string; expiresAt: string } {
	const id = newUuid();
	const token = randomToken(32);
	const now = Date.now();
	const expiresAt = new Date(now + SESSION_MAX_AGE_SEC * 1000).toISOString();
	db.prepare(
		`INSERT INTO sessions (id, user_id, token_hash, created_at, last_seen_at, expires_at, ip, user_agent)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
	).run(
		id,
		userId,
		sha256Hex(token),
		new Date(now).toISOString(),
		new Date(now).toISOString(),
		expiresAt,
		ip.slice(0, 64),
		userAgent.slice(0, 255)
	);
	return { token, id, expiresAt };
}

export interface ValidatedSession {
	user: AuthUser;
	sessionId: string;
	renewed: boolean;
	expiresAt: string;
}

export function validateSession(db: Db, token: string | undefined): ValidatedSession | null {
	if (!token) return null;
	const now = Date.now();
	const nowString = new Date(now).toISOString();
	const row = db
		.prepare(
			`SELECT s.id AS session_id, s.last_seen_at, s.expires_at,
			        u.id AS user_id, u.username
			 FROM sessions s
			 JOIN users u ON u.id = s.user_id
			 WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?`
		)
		.get(sha256Hex(token), nowString) as
		| {
				session_id: string;
				last_seen_at: string;
				expires_at: string;
				user_id: string;
				username: string;
		  }
		| undefined;
	if (!row) return null;

	const lastSeen = Date.parse(row.last_seen_at);
	let renewed = false;
	let expiresAt = row.expires_at;

	if (!Number.isFinite(lastSeen) || now - lastSeen >= SESSION_RENEW_AFTER_MS) {
		renewed = true;
		expiresAt = new Date(now + SESSION_MAX_AGE_SEC * 1000).toISOString();
		db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(
			nowString,
			expiresAt,
			row.session_id
		);
	} else if (now - lastSeen >= 5 * 60 * 1000) {
		db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(nowString, row.session_id);
	}

	return {
		user: { id: row.user_id, username: row.username },
		sessionId: row.session_id,
		renewed,
		expiresAt
	};
}

export function revokeSessionByToken(db: Db, token: string | undefined): void {
	if (!token) return;
	db.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(
		nowIso(),
		sha256Hex(token)
	);
}

export function revokeSessionById(db: Db, userId: string, sessionId: string): boolean {
	const result = db
		.prepare(
			'UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL'
		)
		.run(nowIso(), sessionId, userId);
	return result.changes > 0;
}

export function revokeOtherSessions(db: Db, userId: string, currentSessionId: string): number {
	const result = db
		.prepare(
			`UPDATE sessions SET revoked_at = ?
			 WHERE user_id = ? AND id <> ? AND revoked_at IS NULL`
		)
		.run(nowIso(), userId, currentSessionId);
	return result.changes;
}

export function revokeAllSessions(db: Db, userId: string): number {
	const result = db
		.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
		.run(nowIso(), userId);
	return result.changes;
}

export interface SessionInfo {
	id: string;
	createdAt: string;
	lastSeenAt: string;
	expiresAt: string;
	ip: string;
	userAgent: string;
	isCurrent: boolean;
}

export function listSessions(db: Db, userId: string, currentSessionId: string): SessionInfo[] {
	const now = nowIso();
	const rows = db
		.prepare(
			`SELECT id, created_at, last_seen_at, expires_at, ip, user_agent
			 FROM sessions
			 WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
			 ORDER BY last_seen_at DESC`
		)
		.all(userId, now) as Array<{
		id: string;
		created_at: string;
		last_seen_at: string;
		expires_at: string;
		ip: string | null;
		user_agent: string | null;
	}>;
	return rows.map((row) => ({
		id: row.id,
		createdAt: row.created_at,
		lastSeenAt: row.last_seen_at,
		expiresAt: row.expires_at,
		ip: row.ip ?? '',
		userAgent: row.user_agent ?? '',
		isCurrent: row.id === currentSessionId
	}));
}

export function countUnusedRecoveryCodes(db: Db, userId: string): number {
	const row = db
		.prepare('SELECT COUNT(*) AS count FROM recovery_codes WHERE user_id = ? AND used_at IS NULL')
		.get(userId) as { count: number };
	return row.count;
}

export async function regenerateRecoveryCodesForUser(
	db: Db,
	userId: string
): Promise<string[]> {
	const { codes, hashes } = await generateRecoveryCodes(10);
	const now = nowIso();
	const replace = db.transaction(() => {
		db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
		const insert = db.prepare(
			'INSERT INTO recovery_codes (user_id, code_hash, created_at) VALUES (?, ?, ?)'
		);
		for (const hash of hashes) insert.run(userId, hash, now);
	});
	replace();
	return codes;
}

export function isUniqueConstraintError(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		String((error as { code?: string }).code).startsWith('SQLITE_CONSTRAINT')
	);
}

export async function updatePassword(
	db: Db,
	userId: string,
	newPassword: string
): Promise<void> {
	const passwordHash = await hashPassword(newPassword);
	db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
		passwordHash,
		nowIso(),
		userId
	);
}

export function updateUsername(db: Db, userId: string, username: string): boolean {
	const usernameNorm = normalizeSearchText(username);
	try {
		db.prepare(
			'UPDATE users SET username = ?, username_norm = ?, updated_at = ? WHERE id = ?'
		).run(username, usernameNorm, nowIso(), userId);
		return true;
	} catch (error) {
		if (isUniqueConstraintError(error)) return false;
		throw error;
	}
}

export function setPendingTotp(
	db: Db,
	userId: string,
	secret: string,
	ttlMs = 10 * 60 * 1000
): void {
	db.prepare(
		`INSERT INTO app_state (key, value) VALUES (?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value`
	).run(`totp_reset_${userId}`, JSON.stringify({ secret, expiresAt: Date.now() + ttlMs }));
}

export function getPendingTotp(db: Db, userId: string): string | null {
	const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(`totp_reset_${userId}`) as
		| { value: string }
		| undefined;
	if (!row) return null;
	try {
		const parsed = JSON.parse(row.value) as { secret?: unknown; expiresAt?: unknown };
		if (typeof parsed.secret !== 'string' || typeof parsed.expiresAt !== 'number') return null;
		if (parsed.expiresAt < Date.now()) return null;
		return parsed.secret;
	} catch {
		return null;
	}
}

export function clearPendingTotp(db: Db, userId: string): void {
	db.prepare('DELETE FROM app_state WHERE key = ?').run(`totp_reset_${userId}`);
}

export function applyPendingTotp(
	db: Db,
	userId: string,
	secret: string,
	lastUsedStep: number | null = null
): void {
	db.prepare(
		'UPDATE users SET totp_secret = ?, totp_last_used_step = ?, updated_at = ? WHERE id = ?'
	).run(secret, lastUsedStep, nowIso(), userId);
}
