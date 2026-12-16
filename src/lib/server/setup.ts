import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AppConfig } from './config';
import { getConfig } from './config';
import type { UserRecord } from './auth';
import { isSetupComplete } from './auth';
import { generateRecoveryCodes, newUuid, randomToken, sha256Hex, timingSafeEqualString } from './crypto';
import { getDb, nowIso, type Db } from './db';
import { logEvent } from './log';
import { SETUP_MAX_AGE_SEC } from './session-cookies';
import { verifyTotpCode } from './totp';

export const MAX_SETUP_CODE_ATTEMPTS = 5;

export function generateSetupToken(): string {
	const hex = randomBytes(16).toString('hex').toUpperCase();
	return hex.match(/.{4}/g)!.join('-');
}

export function normalizeSetupToken(input: string): string {
	return input.toUpperCase().replace(/[^0-9A-F]/g, '');
}

function readTokenFile(tokenPath: string): string | null {
	try {
		const raw = fs.readFileSync(tokenPath, 'utf8').trim();
		return normalizeSetupToken(raw).length === 32 ? raw : null;
	} catch {
		return null;
	}
}

/**
 * Ensure a setup token exists while no admin account is configured.
 * Called at container/process start with `rotate: true` and on `/setup` access
 * with `rotate: false` (recreates the token after a CLI auth reset).
 */
export function ensureSetupToken(
	config: AppConfig = getConfig(),
	options: { rotate?: boolean } = {}
): string | null {
	const db = getDb();
	if (isSetupComplete(db)) {
		fs.rmSync(config.setupTokenPath, { force: true });
		return null;
	}

	if (!options.rotate) {
		const existing = readTokenFile(config.setupTokenPath);
		if (existing) return existing;
	}

	const token = generateSetupToken();
	fs.mkdirSync(path.dirname(config.setupTokenPath), { recursive: true, mode: 0o700 });
	fs.writeFileSync(config.setupTokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
	try {
		fs.chmodSync(config.setupTokenPath, 0o600);
	} catch {
		// Non-POSIX filesystems may not support chmod.
	}

	console.log('============================================================');
	console.log(' RackTrack first-time setup required');
	console.log(` Setup token: ${token}`);
	console.log(` Open ${config.publicOrigin}/setup and enter this token.`);
	console.log(` The token is also stored at ${config.setupTokenPath} (mode 0600).`);
	console.log('============================================================');
	return token;
}

export function verifySetupToken(input: string, config: AppConfig = getConfig()): boolean {
	const stored = readTokenFile(config.setupTokenPath);
	if (!stored) return false;
	const provided = normalizeSetupToken(input);
	if (provided.length !== 32) return false;
	return timingSafeEqualString(provided, normalizeSetupToken(stored));
}

export interface SetupSessionRecord {
	id: string;
	stage: 'token' | 'totp';
	username: string | null;
	usernameNorm: string | null;
	passwordHash: string | null;
	totpSecret: string | null;
	attempts: number;
	expiresAt: string;
}

export function beginSetupSession(db: Db): { token: string; expiresAt: string } {
	const id = newUuid();
	const token = randomToken(32);
	const now = Date.now();
	const expiresAt = new Date(now + SETUP_MAX_AGE_SEC * 1000).toISOString();
	db.prepare('DELETE FROM setup_sessions WHERE expires_at <= ?').run(nowIso());
	db.prepare(
		`INSERT INTO setup_sessions (id, token_hash, stage, created_at, expires_at, attempts)
		 VALUES (?, ?, 'token', ?, ?, 0)`
	).run(id, sha256Hex(token), new Date(now).toISOString(), expiresAt);
	return { token, expiresAt };
}

export function getSetupSession(db: Db, token: string | undefined): SetupSessionRecord | null {
	if (!token) return null;
	const row = db
		.prepare(
			`SELECT id, stage, username, username_norm, password_hash, totp_secret, attempts, expires_at
			 FROM setup_sessions
			 WHERE token_hash = ? AND expires_at > ? AND attempts < ?`
		)
		.get(sha256Hex(token), nowIso(), MAX_SETUP_CODE_ATTEMPTS) as
		| {
				id: string;
				stage: 'token' | 'totp';
				username: string | null;
				username_norm: string | null;
				password_hash: string | null;
				totp_secret: string | null;
				attempts: number;
				expires_at: string;
		  }
		| undefined;
	if (!row) return null;
	return {
		id: row.id,
		stage: row.stage,
		username: row.username,
		usernameNorm: row.username_norm,
		passwordHash: row.password_hash,
		totpSecret: row.totp_secret,
		attempts: row.attempts,
		expiresAt: row.expires_at
	};
}

export function setupSessionSetAccount(
	db: Db,
	sessionId: string,
	data: {
		username: string;
		usernameNorm: string;
		passwordHash: string;
		totpSecret: string;
	}
): boolean {
	const expiresAt = new Date(Date.now() + SETUP_MAX_AGE_SEC * 1000).toISOString();
	const result = db
		.prepare(
			`UPDATE setup_sessions
			 SET stage = 'totp', username = ?, username_norm = ?, password_hash = ?, totp_secret = ?,
			     attempts = 0, expires_at = ?
			 WHERE id = ? AND stage = 'token'`
		)
		.run(data.username, data.usernameNorm, data.passwordHash, data.totpSecret, expiresAt, sessionId);
	return result.changes === 1;
}

export function recordSetupFailure(db: Db, sessionId: string): void {
	db.prepare('UPDATE setup_sessions SET attempts = attempts + 1 WHERE id = ?').run(sessionId);
}

export type CompleteSetupResult =
	| { ok: true; user: UserRecord; recoveryCodes: string[] }
	| { ok: false; error: 'invalid-code' | 'already-complete' };

export async function completeSetup(
	db: Db,
	config: AppConfig,
	sessionId: string,
	code: string,
	now: number = Date.now()
): Promise<CompleteSetupResult> {
	if (isSetupComplete(db)) return { ok: false, error: 'already-complete' };
	const row = db
		.prepare(
			`SELECT id, stage, username, username_norm, password_hash, totp_secret, attempts
			 FROM setup_sessions WHERE id = ? AND expires_at > ? AND attempts < ?`
		)
		.get(sessionId, new Date(now).toISOString(), MAX_SETUP_CODE_ATTEMPTS) as
		| {
				id: string;
				stage: string;
				username: string | null;
				username_norm: string | null;
				password_hash: string | null;
				totp_secret: string | null;
				attempts: number;
		  }
		| undefined;
	if (
		!row ||
		row.stage !== 'totp' ||
		!row.username ||
		!row.username_norm ||
		!row.password_hash ||
		!row.totp_secret
	) {
		return { ok: false, error: 'invalid-code' };
	}

	const username = row.username;
	const usernameNorm = row.username_norm;
	const passwordHash = row.password_hash;
	const totpSecret = row.totp_secret;

	const verification = verifyTotpCode(totpSecret, username, code, now, 1);
	if (!verification.valid || verification.step === null) {
		recordSetupFailure(db, row.id);
		return { ok: false, error: 'invalid-code' };
	}
	const setupStep = verification.step;

	const { codes, hashes } = await generateRecoveryCodes(10);
	const userId = newUuid();
	const timestamp = new Date(now).toISOString();

	try {
		const create = db.transaction(() => {
			const existingUser = db.prepare('SELECT 1 AS ok FROM users LIMIT 1').get();
			if (existingUser) throw new SetupAlreadyCompleteError();
			const liveSession = db
				.prepare(
					'SELECT 1 AS ok FROM setup_sessions WHERE id = ? AND stage = ? AND expires_at > ?'
				)
				.get(row.id, 'totp', timestamp);
			if (!liveSession) throw new SetupAlreadyCompleteError();

			db.prepare(
				`INSERT INTO users (id, username, username_norm, password_hash, totp_secret, totp_last_used_step, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
			).run(
				userId,
				username,
				usernameNorm,
				passwordHash,
				totpSecret,
				setupStep,
				timestamp,
				timestamp
			);
			const insertCode = db.prepare(
				'INSERT INTO recovery_codes (user_id, code_hash, created_at) VALUES (?, ?, ?)'
			);
			for (const hash of hashes) insertCode.run(userId, hash, timestamp);
			db.prepare('DELETE FROM setup_sessions').run();
			db.prepare('DELETE FROM auth_challenges').run();
		});
		create();
	} catch (error) {
		if (error instanceof SetupAlreadyCompleteError) {
			return { ok: false, error: 'already-complete' };
		}
		throw error;
	}

	fs.rmSync(config.setupTokenPath, { force: true });
	logEvent('setup.completed', { username });
	return {
		ok: true,
		user: {
			id: userId,
			username,
			usernameNorm,
			passwordHash,
			totpSecret,
			totpLastUsedStep: setupStep,
			createdAt: timestamp,
			updatedAt: timestamp
		},
		recoveryCodes: codes
	};
}

class SetupAlreadyCompleteError extends Error {}
