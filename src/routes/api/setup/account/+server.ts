import { json } from '@sveltejs/kit';
import QRCode from 'qrcode';
import { hashPassword } from '$lib/server/crypto';
import { getDb } from '$lib/server/db';
import { authCookieNames } from '$lib/server/session-cookies';
import { getSetupSession, setupSessionSetAccount } from '$lib/server/setup';
import { generateTotpSecret, totpAuthUri } from '$lib/server/totp';
import { firstIssue, setupAccountSchema } from '$lib/server/validation';
import { normalizeSearchText } from '$lib/scan-utils';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, locals, cookies }) => {
	const config = locals.config;
	const db = getDb();
	const setupToken = cookies.get(authCookieNames(config).setup);
	const session = getSetupSession(db, setupToken);
	if (!session || session.stage !== 'token') {
		return json(
			{ error: 'Setup session expired. Please start again with the setup token.' },
			{ status: 400 }
		);
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid request.' }, { status: 400 });
	}
	const parsed = setupAccountSchema.safeParse(body);
	if (!parsed.success) {
		return json({ error: firstIssue(parsed.error) }, { status: 400 });
	}

	const { username, password } = parsed.data;
	const passwordHash = await hashPassword(password);
	const totpSecret = generateTotpSecret();
	const success = setupSessionSetAccount(db, session.id, {
		username,
		usernameNorm: normalizeSearchText(username),
		passwordHash,
		totpSecret
	});
	if (!success) {
		return json({ error: 'Setup session expired. Please start again.' }, { status: 400 });
	}

	const uri = totpAuthUri(totpSecret, username);
	const qrDataUrl = await QRCode.toDataURL(uri, {
		errorCorrectionLevel: 'M',
		margin: 1,
		width: 240,
		color: { dark: '#0b131d', light: '#ffffff' }
	});

	return json({
		ok: true,
		totp: {
			qrDataUrl,
			secret: totpSecret,
			username
		}
	});
};
