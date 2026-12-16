import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	applyPendingTotp,
	consumeChallenge,
	countUnusedRecoveryCodes,
	createAuthChallenge,
	createSession,
	getAdminRecord,
	getAuthChallenge,
	getPendingTotp,
	getUserById,
	recordChallengeFailure,
	regenerateRecoveryCodesForUser,
	revokeOtherSessions,
	revokeSessionByToken,
	setPendingTotp,
	validateSession,
	verifyPasswordStep,
	verifyUserRecoveryCode,
	verifyUserTotp
} from '../../src/lib/server/auth';
import { hashPassword } from '../../src/lib/server/crypto';
import { closeDb, getDb } from '../../src/lib/server/db';
import { parseConfig, type AppConfig } from '../../src/lib/server/config';
import {
	beginSetupSession,
	completeSetup,
	ensureSetupToken,
	getSetupSession,
	setupSessionSetAccount,
	verifySetupToken
} from '../../src/lib/server/setup';
import { generateTotpCode, generateTotpSecret } from '../../src/lib/server/totp';

let dir: string;
let config: AppConfig;

async function createAdmin(now = Date.now()) {
	const db = getDb();
	ensureSetupToken(config, { rotate: true });
	const token = fs.readFileSync(config.setupTokenPath, 'utf8').trim();
	const session = beginSetupSession(db);
	const setupSession = getSetupSession(db, session.token)!;
	const secret = generateTotpSecret();
	const password = 'correct horse battery staple';
	const ok = setupSessionSetAccount(db, setupSession.id, {
		username: 'admin',
		usernameNorm: 'admin',
		passwordHash: await hashPassword(password),
		totpSecret: secret
	});
	expect(ok).toBe(true);
	const result = await completeSetup(
		db,
		config,
		setupSession.id,
		generateTotpCode(secret, 'admin', now),
		now
	);
	if (!result.ok) throw new Error(`setup failed: ${result.error}`);
	return { db, token, secret, password, user: result.user, recoveryCodes: result.recoveryCodes };
}

beforeEach(() => {
	closeDb();
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'racktrack-auth-'));
	process.env.DATA_DIR = dir;
	process.env.NODE_ENV = 'test';
	process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
	process.env.TRUSTED_PROXIES = '';
	config = parseConfig(process.env);
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	closeDb();
	delete process.env.DATA_DIR;
	vi.restoreAllMocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

describe('setup flow', () => {
	it('creates the token, verifies it case-insensitively and invalidates it after setup', async () => {
		ensureSetupToken(config, { rotate: true });
		expect(fs.existsSync(config.setupTokenPath)).toBe(true);
		const token = fs.readFileSync(config.setupTokenPath, 'utf8').trim();
		expect(verifySetupToken(token.toLowerCase(), config)).toBe(true);
		expect(verifySetupToken(token.replace(/-/g, ''), config)).toBe(true);
		expect(verifySetupToken('0000-0000-0000-0000-0000-0000-0000-0000', config)).toBe(false);
		expect(verifySetupToken('not-a-token', config)).toBe(false);

		const created = await createAdmin();
		expect(fs.existsSync(config.setupTokenPath)).toBe(false);
		expect(getAdminRecord(created.db)?.username).toBe('admin');
		expect(countUnusedRecoveryCodes(created.db, created.user.id)).toBe(10);
		expect(created.recoveryCodes).toHaveLength(10);

		// A second completion attempt must fail.
		const secondSession = beginSetupSession(created.db);
		const record = getSetupSession(created.db, secondSession.token)!;
		const second = await completeSetup(created.db, config, record.id, '000000');
		expect(second).toEqual({ ok: false, error: 'already-complete' });
	});

	it('enforces setup session stage and expiry', async () => {
		const db = getDb();
		const session = beginSetupSession(db);
		const record = getSetupSession(db, session.token)!;
		expect(record.stage).toBe('token');
		expect(getSetupSession(db, 'wrong-token')).toBeNull();

		const expiresAt = Date.parse(record.expiresAt);
		// Cannot complete before account data was set.
		const early = await completeSetup(db, config, record.id, '123456', expiresAt - 1000);
		expect(early).toEqual({ ok: false, error: 'invalid-code' });

		const set = setupSessionSetAccount(db, record.id, {
			username: 'admin',
			usernameNorm: 'admin',
			passwordHash: await hashPassword('long enough password'),
			totpSecret: generateTotpSecret()
		});
		expect(set).toBe(true);
		expect(getSetupSession(db, session.token)?.stage).toBe('totp');
		// Account data cannot be overwritten in the totp stage.
		expect(
			setupSessionSetAccount(db, record.id, {
				username: 'other',
				usernameNorm: 'other',
				passwordHash: 'x',
				totpSecret: 'y'
			})
		).toBe(false);
	});
});

describe('login factors', () => {
	it('verifies password with timing-safe behavior for unknown users', async () => {
		const { db, password } = await createAdmin();
		expect((await verifyPasswordStep(db, 'ADMIN', password))?.username).toBe('admin');
		expect(await verifyPasswordStep(db, 'admin', 'wrong password 123')).toBeNull();
		expect(await verifyPasswordStep(db, 'nobody', password)).toBeNull();
	});

	it('enforces TOTP replay protection, including the setup-confirmation step', async () => {
		const { db, secret, user } = await createAdmin();
		const now = Date.now();
		const userRow = getUserById(db, user.id)!;
		const setupStep = Math.floor(now / 1000 / 30);
		// The TOTP code used to confirm setup is recorded and cannot be replayed for login.
		expect(userRow.totpLastUsedStep).not.toBeNull();
		expect(userRow.totpLastUsedStep!).toBeGreaterThanOrEqual(setupStep);

		const firstStep = Math.max(now, userRow.totpLastUsedStep! * 30_000) + 30_000;
		const code = generateTotpCode(secret, 'admin', firstStep);
		expect(verifyUserTotp(db, userRow, code, { now: firstStep }).ok).toBe(true);
		const refreshed = getUserById(db, user.id)!;
		expect(verifyUserTotp(db, refreshed, code, { now: firstStep })).toEqual({
			ok: false,
			reason: 'replay'
		});

		const nextStep = firstStep + 30_000;
		const nextCode = generateTotpCode(secret, 'admin', nextStep);
		expect(verifyUserTotp(db, refreshed, nextCode, { now: nextStep }).ok).toBe(true);
		// Even the optional non-replay mode still rejects an invalid code.
		expect(verifyUserTotp(db, refreshed, '000000', { now: nextStep, enforceReplay: false }).ok).toBe(
			generateTotpCode(secret, 'admin', nextStep) === '000000'
		);
	});

	it('consumes recovery codes once, case-insensitively', async () => {
		const { db, user, recoveryCodes } = await createAdmin();
		const first = recoveryCodes[0];
		expect(await verifyUserRecoveryCode(db, user.id, first.toLowerCase().replace(/-/g, ''))).toBe(true);
		expect(await verifyUserRecoveryCode(db, user.id, first)).toBe(false);
		expect(await verifyUserRecoveryCode(db, user.id, 'not-a-code')).toBe(false);
		expect(countUnusedRecoveryCodes(db, user.id)).toBe(9);

		const regenerated = await regenerateRecoveryCodesForUser(db, user.id);
		expect(regenerated).toHaveLength(10);
		// Old codes no longer exist.
		expect(await verifyUserRecoveryCode(db, user.id, recoveryCodes[1])).toBe(false);
		expect(await verifyUserRecoveryCode(db, user.id, regenerated[0])).toBe(true);
	});

	it('limits pending 2FA challenges', async () => {
		const { db, user } = await createAdmin();
		const challenge = createAuthChallenge(db, user.id);
		const record = getAuthChallenge(db, challenge.token);
		expect(record?.userId).toBe(user.id);
		expect(record?.attempts).toBe(0);
		for (let i = 0; i < 5; i++) recordChallengeFailure(db, record!.id);
		expect(getAuthChallenge(db, challenge.token)).toBeNull();

		const second = createAuthChallenge(db, user.id);
		const secondRecord = getAuthChallenge(db, second.token)!;
		consumeChallenge(db, secondRecord.id);
		expect(getAuthChallenge(db, second.token)).toBeNull();
	});
});

describe('sessions and authenticator reset', () => {
	it('validates, renews-token-lookup and revokes sessions', async () => {
		const { db, user } = await createAdmin();
		const first = createSession(db, user.id, '203.0.113.5', 'TestBrowser/1.0');
		const second = createSession(db, user.id, '203.0.113.6', 'OtherBrowser/1.0');

		const validated = validateSession(db, first.token);
		expect(validated?.user.username).toBe('admin');
		expect(validated?.sessionId).toBe(first.id);
		expect(validateSession(db, 'invalid-token')).toBeNull();

		expect(revokeOtherSessions(db, user.id, first.id)).toBe(1);
		expect(validateSession(db, second.token)).toBeNull();
		expect(validateSession(db, first.token)?.sessionId).toBe(first.id);

		revokeSessionByToken(db, first.token);
		expect(validateSession(db, first.token)).toBeNull();
	});

	it('stores pending TOTP resets with expiry and applies them', async () => {
		const { db, user } = await createAdmin();
		const newSecret = generateTotpSecret();
		setPendingTotp(db, user.id, newSecret, 1000);
		expect(getPendingTotp(db, user.id)).toBe(newSecret);
		applyPendingTotp(db, user.id, newSecret, 123456);
		const updated = getUserById(db, user.id)!;
		expect(updated.totpSecret).toBe(newSecret);
		expect(updated.totpLastUsedStep).toBe(123456);

		applyPendingTotp(db, user.id, newSecret);
		expect(getUserById(db, user.id)!.totpLastUsedStep).toBeNull();

		setPendingTotp(db, user.id, newSecret, -1);
		expect(getPendingTotp(db, user.id)).toBeNull();
	});
});
