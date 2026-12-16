import { describe, expect, it } from 'vitest';
import {
	generateTotpCode,
	generateTotpSecret,
	totpAuthUri,
	verifyTotpCode
} from '../../src/lib/server/totp';

describe('TOTP', () => {
	it('generates valid secrets and auth URIs', () => {
		const secret = generateTotpSecret();
		expect(secret).toMatch(/^[A-Z2-7]+=*$/);
		expect(secret.length).toBeGreaterThanOrEqual(32);
		const uri = totpAuthUri(secret, 'admin');
		expect(uri).toContain('otpauth://totp/RackTrack:admin');
		expect(uri).toContain('issuer=RackTrack');
	});

	it('validates codes with a +/- one step window and rejects others', () => {
		const secret = generateTotpSecret();
		const now = 1_800_000_000_000;
		const code = generateTotpCode(secret, 'admin', now);
		expect(code).toMatch(/^\d{6}$/);
		expect(verifyTotpCode(secret, 'admin', code, now).valid).toBe(true);
		expect(verifyTotpCode(secret, 'admin', code, now + 30_000).valid).toBe(true);
		expect(verifyTotpCode(secret, 'admin', code, now - 30_000).valid).toBe(true);
		expect(verifyTotpCode(secret, 'admin', code, now + 90_000).valid).toBe(false);
		expect(verifyTotpCode(secret, 'admin', '000000', now).valid).toBe(
			generateTotpCode(secret, 'admin', now) === '000000'
		);
		expect(verifyTotpCode(secret, 'admin', 'abcdef', now).valid).toBe(false);
		expect(verifyTotpCode(secret, 'admin', '12345', now).valid).toBe(false);
	});

	it('returns the matched time step', () => {
		const secret = generateTotpSecret();
		const now = 1_800_000_000_000;
		const step = Math.floor(now / 1000 / 30);
		const code = generateTotpCode(secret, 'admin', now + 30_000);
		expect(verifyTotpCode(secret, 'admin', code, now).step).toBe(step + 1);
	});
});
