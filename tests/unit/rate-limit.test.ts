import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, openDatabase, type Db } from '../../src/lib/server/db';
import {
	checkRateLimit,
	clearRateLimit,
	recordRateLimitFailure
} from '../../src/lib/server/rate-limit';

let db: Db;
let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'racktrack-rl-'));
	db = openDatabase(path.join(dir, 'test.sqlite'));
});

afterEach(() => {
	closeDb();
	try {
		db.close();
	} catch {
		// already closed
	}
	fs.rmSync(dir, { recursive: true, force: true });
});

describe('rate limiting', () => {
	const rule = { max: 3, windowMs: 1000, blockMs: 5000 };

	it('blocks after max failures and reports Retry-After', () => {
		const start = 1_000_000;
		expect(checkRateLimit(db, 'k', start).blocked).toBe(false);
		recordRateLimitFailure(db, 'k', rule, start);
		recordRateLimitFailure(db, 'k', rule, start + 100);
		expect(checkRateLimit(db, 'k', start + 200).blocked).toBe(false);
		recordRateLimitFailure(db, 'k', rule, start + 200);
		const blocked = checkRateLimit(db, 'k', start + 300);
		expect(blocked.blocked).toBe(true);
		expect(blocked.retryAfterSec).toBe(5);
		// Still blocked before expiry.
		expect(checkRateLimit(db, 'k', start + 4000).blocked).toBe(true);
	});

	it('starts fresh after the block expires', () => {
		const start = 2_000_000;
		for (let i = 0; i < 3; i++) recordRateLimitFailure(db, 'k', rule, start + i);
		expect(checkRateLimit(db, 'k', start + 100).blocked).toBe(true);
		const after = start + 100 + 5000;
		expect(checkRateLimit(db, 'k', after).blocked).toBe(false);
		recordRateLimitFailure(db, 'k', rule, after + 1);
		expect(checkRateLimit(db, 'k', after + 2).blocked).toBe(false);
	});

	it('resets the count after the window elapses', () => {
		const start = 3_000_000;
		for (let i = 0; i < 2; i++) recordRateLimitFailure(db, 'k', rule, start);
		recordRateLimitFailure(db, 'k', rule, start + 1500);
		expect(checkRateLimit(db, 'k', start + 1600).blocked).toBe(false);
	});

	it('clears counters explicitly', () => {
		const start = 4_000_000;
		for (let i = 0; i < 3; i++) recordRateLimitFailure(db, 'k', rule, start);
		expect(checkRateLimit(db, 'k', start + 10).blocked).toBe(true);
		clearRateLimit(db, 'k');
		expect(checkRateLimit(db, 'k', start + 20).blocked).toBe(false);
	});
});
