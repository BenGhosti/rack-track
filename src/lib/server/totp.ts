import { Secret, TOTP } from 'otpauth';

const ISSUER = 'RackTrack';
const PERIOD_SECONDS = 30;

export function generateTotpSecret(): string {
	return new Secret({ size: 20 }).base32;
}

function makeTotp(secretBase32: string, username: string): TOTP {
	return new TOTP({
		issuer: ISSUER,
		label: username,
		algorithm: 'SHA1',
		digits: 6,
		period: PERIOD_SECONDS,
		secret: Secret.fromBase32(secretBase32)
	});
}

export function totpAuthUri(secretBase32: string, username: string): string {
	return makeTotp(secretBase32, username).toString();
}

/** Generate the current code (used by tests and CLI helpers; never log this in production). */
export function generateTotpCode(
	secretBase32: string,
	username: string,
	timestampMs: number = Date.now()
): string {
	return makeTotp(secretBase32, username).generate({ timestamp: timestampMs });
}

export function verifyTotpCode(
	secretBase32: string,
	username: string,
	token: string,
	timestampMs: number = Date.now(),
	window = 1
): { valid: boolean; step: number | null } {
	const cleaned = token.replace(/[\s-]/g, '');
	if (!/^\d{6}$/.test(cleaned)) return { valid: false, step: null };
	try {
		const totp = makeTotp(secretBase32, username);
		const delta = totp.validate({ token: cleaned, timestamp: timestampMs, window });
		if (delta === null || delta === undefined) return { valid: false, step: null };
		const currentStep = Math.floor(timestampMs / 1000 / PERIOD_SECONDS);
		return { valid: true, step: currentStep + delta };
	} catch {
		return { valid: false, step: null };
	}
}
