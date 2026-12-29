import type { Db } from './db';

export interface RateLimitRule {
	max: number;
	windowMs: number;
	blockMs: number;
}

const MINUTE = 60_000;

export const RATE_LIMIT_RULES = {
	login: { max: 10, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE },
	otp: { max: 10, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE },
	setup: { max: 5, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE },
	// Step-up re-authentication in Settings (password/TOTP confirmation for sensitive changes).
	stepup: { max: 8, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE },
	// In-app AI assistant requests (each can call the configured provider).
	aiChat: { max: 40, windowMs: 10 * MINUTE, blockMs: 5 * MINUTE }
} satisfies Record<string, RateLimitRule>;

export type RateLimitKind = keyof typeof RATE_LIMIT_RULES;

interface RateLimitRow {
	key: string;
	count: number;
	window_started_at: number;
	blocked_until: number | null;
}

export function rateLimitKey(kind: RateLimitKind, ip: string): string {
	return `${kind}:${ip}`;
}

export function checkRateLimit(
	db: Db,
	key: string,
	now: number = Date.now()
): { blocked: boolean; retryAfterSec: number } {
	const row = db
		.prepare('SELECT key, count, window_started_at, blocked_until FROM rate_limits WHERE key = ?')
		.get(key) as RateLimitRow | undefined;
	if (!row) return { blocked: false, retryAfterSec: 0 };

	if (row.blocked_until !== null) {
		if (row.blocked_until > now) {
			return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((row.blocked_until - now) / 1000)) };
		}
		// Block expired: start fresh.
		db.prepare('DELETE FROM rate_limits WHERE key = ?').run(key);
		return { blocked: false, retryAfterSec: 0 };
	}
	return { blocked: false, retryAfterSec: 0 };
}

export function recordRateLimitFailure(
	db: Db,
	key: string,
	rule: RateLimitRule,
	now: number = Date.now()
): void {
	const row = db
		.prepare('SELECT key, count, window_started_at, blocked_until FROM rate_limits WHERE key = ?')
		.get(key) as RateLimitRow | undefined;

	let count = 1;
	let windowStartedAt = now;
	let blockedUntil: number | null = null;

	if (row) {
		if (row.blocked_until !== null && row.blocked_until > now) return;
		if (now - row.window_started_at >= rule.windowMs) {
			count = 1;
			windowStartedAt = now;
		} else {
			count = row.count + 1;
			windowStartedAt = row.window_started_at;
		}
		if (count >= rule.max) blockedUntil = now + rule.blockMs;
	}

	db.prepare(
		`INSERT INTO rate_limits (key, count, window_started_at, blocked_until)
		 VALUES (?, ?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET
			count = excluded.count,
			window_started_at = excluded.window_started_at,
			blocked_until = excluded.blocked_until`
	).run(key, count, windowStartedAt, blockedUntil);

	// Opportunistic cleanup of stale counters.
	if (Math.random() < 0.05) {
		db.prepare(
			'DELETE FROM rate_limits WHERE window_started_at < ? AND (blocked_until IS NULL OR blocked_until < ?)'
		).run(now - 24 * 60 * MINUTE, now);
	}
}

export function clearRateLimit(db: Db, key: string): void {
	db.prepare('DELETE FROM rate_limits WHERE key = ?').run(key);
}
