import { fail, redirect } from '@sveltejs/kit';
import QRCode from 'qrcode';
import {
	createApiKey as createApiKeyRecord,
	listApiKeys,
	revokeApiKey as revokeApiKeyRecord
} from '$lib/server/api-keys';
import {
	applyPendingTotp,
	clearPendingTotp,
	countUnusedRecoveryCodes,
	getAdminRecord,
	getPendingTotp,
	listSessions,
	regenerateRecoveryCodesForUser,
	revokeOtherSessions,
	revokeSessionById,
	setPendingTotp,
	updatePassword,
	updateUsername,
	verifyUserTotp,
	type UserRecord
} from '$lib/server/auth';
import {
	createCategory,
	deleteCategory,
	listCategories,
	renameCategory
} from '$lib/server/categories';
import { isAiEnabled, setAiEnabled } from '$lib/server/chat';
import { verifyPassword } from '$lib/server/crypto';
import { getDb, type Db } from '$lib/server/db';
import { UserError } from '$lib/server/errors';
import { logEvent } from '$lib/server/log';
import {
	checkRateLimit,
	clearRateLimit,
	RATE_LIMIT_RULES,
	rateLimitKey,
	recordRateLimitFailure
} from '$lib/server/rate-limit';
import { clearSessionCookie } from '$lib/server/session-cookies';
import { generateTotpSecret, totpAuthUri, verifyTotpCode } from '$lib/server/totp';
import {
	categoryNameSchema,
	firstIssue,
	passwordSchema,
	usernameSchema
} from '$lib/server/validation';
import type { Actions, PageServerLoad } from './$types';

function requireAdmin(db: Db): UserRecord {
	const user = getAdminRecord(db);
	if (!user) throw new Error('Admin account missing');
	return user;
}

export const load: PageServerLoad = ({ locals }) => {
	const db = getDb();
	const user = requireAdmin(db);
	return {
		username: user.username,
		recoveryCodesRemaining: countUnusedRecoveryCodes(db, user.id),
		sessions: listSessions(db, user.id, locals.sessionId ?? ''),
		categories: listCategories(db),
		pendingTotp: Boolean(getPendingTotp(db, user.id)),
		apiKeys: listApiKeys(db),
		mcpUrl: `${locals.config.publicOrigin}/mcp`,
		ai: {
			configured: locals.config.ai.configured,
			enabled: isAiEnabled(db),
			apiUrlDisplay: (() => {
				if (!locals.config.ai.apiUrl) return null;
				try {
					const url = new URL(locals.config.ai.apiUrl);
					return `${url.origin}${url.pathname}`;
				} catch {
					return null;
				}
			})(),
			model: locals.config.ai.model,
			hasKey: Boolean(locals.config.ai.apiKey)
		}
	};
};

function stepUpBlockedMessage(retryAfterSec: number): string {
	return `Too many failed verification attempts. Try again in ${retryAfterSec} seconds.`;
}

interface StepUpError {
	status: 400 | 429;
	error: string;
}

async function verifySensitive(
	db: Db,
	user: UserRecord,
	currentPassword: string,
	totpCode: string,
	ip: string
): Promise<StepUpError | null> {
	const key = rateLimitKey('stepup', ip);
	const limit = checkRateLimit(db, key);
	if (limit.blocked) return { status: 429, error: stepUpBlockedMessage(limit.retryAfterSec) };

	const passwordOk = await verifyPassword(user.passwordHash, currentPassword);
	if (!passwordOk) {
		recordRateLimitFailure(db, key, RATE_LIMIT_RULES.stepup);
		return { status: 400, error: 'Current password is incorrect.' };
	}
	const totpResult = verifyUserTotp(db, user, totpCode);
	if (!totpResult.ok) {
		recordRateLimitFailure(db, key, RATE_LIMIT_RULES.stepup);
		return {
			status: 400,
			error:
				totpResult.reason === 'replay'
					? 'This authenticator code was already used. Wait for the next code from your app.'
					: 'Invalid authenticator code.'
		};
	}
	clearRateLimit(db, key);
	return null;
}

export const actions: Actions = {
	changeUsername: async ({ request, locals }) => {
		const form = await request.formData();
		const db = getDb();
		const user = requireAdmin(db);
		const parsedName = usernameSchema.safeParse(String(form.get('username') ?? ''));
		if (!parsedName.success) return fail(400, { error: firstIssue(parsedName.error) });
		const key = rateLimitKey('stepup', locals.clientIp);
		const limit = checkRateLimit(db, key);
		if (limit.blocked) return fail(429, { error: stepUpBlockedMessage(limit.retryAfterSec) });
		const currentPassword = String(form.get('currentPassword') ?? '');
		if (!(await verifyPassword(user.passwordHash, currentPassword))) {
			recordRateLimitFailure(db, key, RATE_LIMIT_RULES.stepup);
			return fail(400, { error: 'Current password is incorrect.' });
		}
		clearRateLimit(db, key);
		if (!updateUsername(db, user.id, parsedName.data)) {
			return fail(400, { error: 'This username is already in use.' });
		}
		logEvent('account.username.changed', { username: parsedName.data, ip: locals.clientIp });
		return { action: 'changeUsername' as const, success: 'Username updated.' };
	},

	changePassword: async ({ request, locals }) => {
		const form = await request.formData();
		const db = getDb();
		const user = requireAdmin(db);
		const parsedPassword = passwordSchema.safeParse(String(form.get('newPassword') ?? ''));
		if (!parsedPassword.success) return fail(400, { error: firstIssue(parsedPassword.error) });
		if (parsedPassword.data !== String(form.get('confirmPassword') ?? '')) {
			return fail(400, { error: 'New passwords do not match.' });
		}
		const sensitiveError = await verifySensitive(
			db,
			user,
			String(form.get('currentPassword') ?? ''),
			String(form.get('totpCode') ?? ''),
			locals.clientIp
		);
		if (sensitiveError) return fail(sensitiveError.status, { error: sensitiveError.error });

		await updatePassword(db, user.id, parsedPassword.data);
		if (locals.sessionId) revokeOtherSessions(db, user.id, locals.sessionId);
		logEvent('account.password.changed', { username: user.username, ip: locals.clientIp });
		return {
			action: 'changePassword' as const,
			success: 'Password updated. All other sessions have been signed out.'
		};
	},

	regenerateRecovery: async ({ request, locals }) => {
		const form = await request.formData();
		const db = getDb();
		const user = requireAdmin(db);
		const sensitiveError = await verifySensitive(
			db,
			user,
			String(form.get('currentPassword') ?? ''),
			String(form.get('totpCode') ?? ''),
			locals.clientIp
		);
		if (sensitiveError) return fail(sensitiveError.status, { error: sensitiveError.error });

		const recoveryCodes = await regenerateRecoveryCodesForUser(db, user.id);
		logEvent('account.recovery.regenerated', { username: user.username, ip: locals.clientIp });
		return {
			action: 'regenerateRecovery' as const,
			success: 'New recovery codes generated. Previous codes no longer work.',
			recoveryCodes
		};
	},

	beginTotpReset: async ({ request, locals }) => {
		const form = await request.formData();
		const db = getDb();
		const user = requireAdmin(db);
		const sensitiveError = await verifySensitive(
			db,
			user,
			String(form.get('currentPassword') ?? ''),
			String(form.get('totpCode') ?? ''),
			locals.clientIp
		);
		if (sensitiveError) return fail(sensitiveError.status, { error: sensitiveError.error });

		const secret = generateTotpSecret();
		setPendingTotp(db, user.id, secret);
		const uri = totpAuthUri(secret, user.username);
		const qrDataUrl = await QRCode.toDataURL(uri, {
			errorCorrectionLevel: 'M',
			margin: 1,
			width: 240,
			color: { dark: '#0b131d', light: '#ffffff' }
		});
		return {
			action: 'beginTotpReset' as const,
			totpSetup: { qrDataUrl, secret },
			info: 'Scan the new QR code with your authenticator app, then enter a code from it to confirm.'
		};
	},

	confirmTotpReset: async ({ request, locals }) => {
		const form = await request.formData();
		const db = getDb();
		const user = requireAdmin(db);
		const secret = getPendingTotp(db, user.id);
		if (!secret) {
			return fail(400, { error: 'Authenticator setup expired. Please start again.' });
		}
		const key = rateLimitKey('stepup', locals.clientIp);
		const limit = checkRateLimit(db, key);
		if (limit.blocked) return fail(429, { error: stepUpBlockedMessage(limit.retryAfterSec) });
		const verification = verifyTotpCode(secret, user.username, String(form.get('newTotpCode') ?? ''));
		if (!verification.valid || verification.step === null) {
			recordRateLimitFailure(db, key, RATE_LIMIT_RULES.stepup);
			return fail(400, { error: 'Invalid code from the new authenticator. Please try again.' });
		}
		clearRateLimit(db, key);
		applyPendingTotp(db, user.id, secret, verification.step);
		clearPendingTotp(db, user.id);
		if (locals.sessionId) revokeOtherSessions(db, user.id, locals.sessionId);
		logEvent('account.totp.changed', { username: user.username, ip: locals.clientIp });
		return {
			action: 'confirmTotpReset' as const,
			success: 'Authenticator updated. All other sessions have been signed out.'
		};
	},

	revokeSession: async ({ request, locals, cookies }) => {
		const form = await request.formData();
		const db = getDb();
		const user = requireAdmin(db);
		const sessionId = String(form.get('sessionId') ?? '');
		if (!sessionId) return fail(400, { error: 'Missing session.' });
		if (sessionId === locals.sessionId) {
			revokeSessionById(db, user.id, sessionId);
			clearSessionCookie(cookies, locals.config);
			logEvent('auth.session.revoked', { username: user.username, self: true });
			redirect(303, '/login');
		}
		const revoked = revokeSessionById(db, user.id, sessionId);
		if (!revoked) return fail(400, { error: 'Session not found or already signed out.' });
		logEvent('auth.session.revoked', { username: user.username, self: false });
		return { action: 'revokeSession' as const, success: 'Session signed out.' };
	},

	revokeOtherSessions: async ({ locals }) => {
		const db = getDb();
		const user = requireAdmin(db);
		if (!locals.sessionId) return fail(400, { error: 'Current session not found.' });
		const count = revokeOtherSessions(db, user.id, locals.sessionId);
		logEvent('auth.session.revoked_others', { username: user.username, count });
		return {
			action: 'revokeOtherSessions' as const,
			success:
				count === 0
					? 'No other active sessions.'
					: `${count} other session${count === 1 ? '' : 's'} signed out.`
		};
	},

	toggleAi: async ({ request, locals }) => {
		const form = await request.formData();
		const enabled = String(form.get('enabled') ?? '') === 'true';
		const db = getDb();
		if (enabled && !locals.config.ai.configured) {
			return fail(400, {
				error:
					'AI provider is not configured. Set AI_API_URL (and optionally AI_MODEL and AI_API_KEY) in the server environment and restart RackTrack.'
			});
		}
		setAiEnabled(db, enabled);
		logEvent('ai.toggled', {
			enabled,
			username: locals.user?.username ?? null,
			ip: locals.clientIp
		});
		return {
			action: 'toggleAi' as const,
			success: enabled
				? 'AI assistant enabled. Open AI Chat from the navigation.'
				: 'AI assistant disabled. Chat history is kept until deleted.'
		};
	},

	createCategory: async ({ request }) => {
		const form = await request.formData();
		const parsed = categoryNameSchema.safeParse(String(form.get('name') ?? ''));
		if (!parsed.success) return fail(400, { error: firstIssue(parsed.error) });
		try {
			createCategory(getDb(), parsed.data);
		} catch (error) {
			if (error instanceof UserError) return fail(400, { error: error.message });
			throw error;
		}
		return { action: 'createCategory' as const, success: 'Category created.' };
	},

	renameCategory: async ({ request }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const parsed = categoryNameSchema.safeParse(String(form.get('name') ?? ''));
		if (!parsed.success) return fail(400, { error: firstIssue(parsed.error) });
		try {
			renameCategory(getDb(), id, parsed.data);
		} catch (error) {
			if (error instanceof UserError) return fail(400, { error: error.message });
			throw error;
		}
		return { action: 'renameCategory' as const, success: 'Category renamed.' };
	},

	deleteCategory: async ({ request }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		try {
			deleteCategory(getDb(), id);
		} catch (error) {
			if (error instanceof UserError) return fail(400, { error: error.message });
			throw error;
		}
		return { action: 'deleteCategory' as const, success: 'Category deleted.' };
	},

	createApiKey: async ({ request, locals }) => {
		const form = await request.formData();
		const name = String(form.get('name') ?? '');
		try {
			const { key, token } = createApiKeyRecord(getDb(), name);
			logEvent('mcp.apikey.created', {
				keyId: key.id,
				keyPrefix: key.keyPrefix,
				username: locals.user?.username ?? null,
				ip: locals.clientIp
			});
			return {
				action: 'createApiKey' as const,
				success: 'API key created. Copy it now — it will not be shown again.',
				newApiKey: { token, name: key.name, keyPrefix: key.keyPrefix }
			};
		} catch (error) {
			if (error instanceof UserError) return fail(400, { error: error.message });
			throw error;
		}
	},

	revokeApiKey: async ({ request, locals }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		if (!id) return fail(400, { error: 'Missing API key.' });
		const revoked = revokeApiKeyRecord(getDb(), id);
		if (!revoked) return fail(400, { error: 'API key not found or already revoked.' });
		logEvent('mcp.apikey.revoked', {
			keyId: id,
			username: locals.user?.username ?? null,
			ip: locals.clientIp
		});
		return {
			action: 'revokeApiKey' as const,
			success: 'API key revoked. Requests with this key are rejected immediately.'
		};
	}
};
