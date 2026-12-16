import { describe, expect, it } from 'vitest';
import {
	canonicalIp,
	ipInCidr,
	isLoopbackAddress,
	isTrustedAddress,
	isTrustedHttps,
	parseCidr,
	parseIp,
	resolveClientIp
} from '../../src/lib/server/proxy';

function headers(entries: Record<string, string>) {
	const normalized = new Map(Object.entries(entries).map(([key, value]) => [key.toLowerCase(), value]));
	return { get: (name: string) => normalized.get(name.toLowerCase()) ?? null };
}

describe('IP parsing', () => {
	it('parses IPv4, IPv6 and IPv4-mapped addresses', () => {
		expect(parseIp('192.168.1.10')).toEqual({ version: 4, bytes: [192, 168, 1, 10] });
		expect(parseIp('::ffff:192.168.1.10')).toEqual({ version: 4, bytes: [192, 168, 1, 10] });
		expect(canonicalIp('::1')).toBe('::1');
		expect(canonicalIp('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8::1');
		expect(canonicalIp('::ffff:10.0.0.5')).toBe('10.0.0.5');
	});

	it('rejects malformed addresses', () => {
		for (const bad of ['', '999.1.1.1', '1.2.3', '010.0.0.1', '2001:db8:::1', 'hello', '1.2.3.4.5']) {
			expect(parseIp(bad), bad).toBeNull();
		}
	});
});

describe('CIDR matching', () => {
	const trusted = [parseCidr('192.168.1.10/32'), parseCidr('10.0.0.0/8'), parseCidr('2001:db8::/32')];

	it('matches IPv4 and IPv6 ranges', () => {
		expect(isTrustedAddress(parseIp('192.168.1.10')!, trusted)).toBe(true);
		expect(isTrustedAddress(parseIp('::ffff:192.168.1.10')!, trusted)).toBe(true);
		expect(isTrustedAddress(parseIp('192.168.1.11')!, trusted)).toBe(false);
		expect(isTrustedAddress(parseIp('10.25.3.4')!, trusted)).toBe(true);
		expect(isTrustedAddress(parseIp('11.0.0.1')!, trusted)).toBe(false);
		expect(isTrustedAddress(parseIp('2001:db8:abcd::1')!, trusted)).toBe(true);
		expect(isTrustedAddress(parseIp('2001:db9::1')!, trusted)).toBe(false);
	});

	it('validates CIDR syntax', () => {
		expect(parseCidr('192.168.1.10').prefix).toBe(32);
		expect(parseCidr('2001:db8::/48').prefix).toBe(48);
		expect(() => parseCidr('192.168.1.10/33')).toThrow();
		expect(() => parseCidr('192.168.1.10/-1')).toThrow();
		expect(() => parseCidr('garbage')).toThrow();
		expect(ipInCidr(parseIp('192.168.1.10')!, parseCidr('192.168.1.10/32'))).toBe(true);
	});

	it('detects loopback addresses', () => {
		expect(isLoopbackAddress('127.0.0.1')).toBe(true);
		expect(isLoopbackAddress('::1')).toBe(true);
		expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
		expect(isLoopbackAddress('192.168.1.5')).toBe(false);
		expect(isLoopbackAddress('invalid')).toBe(false);
	});
});

describe('resolveClientIp (trusted proxies only)', () => {
	const trusted = [parseCidr('192.168.1.10/32')];

	it('ignores spoofed forwarding headers from untrusted peers', () => {
		const h = headers({
			'x-real-ip': '1.2.3.4',
			'cf-connecting-ip': '5.6.7.8',
			'x-forwarded-for': '9.9.9.9'
		});
		expect(resolveClientIp('192.168.1.50', h, trusted, 'x-real-ip')).toBe('192.168.1.50');
		expect(resolveClientIp('192.168.1.50', h, trusted, 'cf-connecting-ip')).toBe('192.168.1.50');
		expect(resolveClientIp('192.168.1.50', h, trusted, 'x-forwarded-for')).toBe('192.168.1.50');
	});

	it('uses forwarding headers from a trusted peer', () => {
		expect(
			resolveClientIp('192.168.1.10', headers({ 'x-real-ip': '203.0.113.5' }), trusted, 'x-real-ip')
		).toBe('203.0.113.5');
		expect(
			resolveClientIp(
				'::ffff:192.168.1.10',
				headers({ 'cf-connecting-ip': '2001:db8::99' }),
				trusted,
				'cf-connecting-ip'
			)
		).toBe('2001:db8::99');
	});

	it('falls back to the proxy IP for missing or invalid headers', () => {
		expect(resolveClientIp('192.168.1.10', headers({}), trusted, 'x-real-ip')).toBe('192.168.1.10');
		expect(
			resolveClientIp('192.168.1.10', headers({ 'x-real-ip': 'not-an-ip' }), trusted, 'x-real-ip')
		).toBe('192.168.1.10');
		expect(
			resolveClientIp(
				'192.168.1.10',
				headers({ 'x-real-ip': '203.0.113.7, 192.168.1.10' }),
				trusted,
				'x-real-ip'
			)
		).toBe('203.0.113.7');
	});

	it('walks X-Forwarded-For from right to left, skipping trusted hops', () => {
		const chain = headers({
			'x-forwarded-for': '198.51.100.1, 203.0.113.5, 192.168.1.10'
		});
		expect(resolveClientIp('192.168.1.10', chain, trusted, 'x-forwarded-for')).toBe('203.0.113.5');

		const spoofedLeft = headers({
			'x-forwarded-for': '198.51.100.1, 203.0.113.5, 192.168.1.10, 192.168.1.10'
		});
		expect(resolveClientIp('192.168.1.10', spoofedLeft, trusted, 'x-forwarded-for')).toBe(
			'203.0.113.5'
		);

		const allTrusted = headers({ 'x-forwarded-for': '192.168.1.10, 192.168.1.10' });
		expect(resolveClientIp('192.168.1.10', allTrusted, trusted, 'x-forwarded-for')).toBe(
			'192.168.1.10'
		);
	});

	it('requires a trusted proxy and X-Forwarded-Proto=https for HTTPS', () => {
		const h = headers({ 'x-forwarded-proto': 'https' });
		expect(isTrustedHttps('192.168.1.10', h, trusted)).toBe(true);
		expect(isTrustedHttps('192.168.1.50', h, trusted)).toBe(false);
		expect(isTrustedHttps('192.168.1.10', headers({ 'x-forwarded-proto': 'http' }), trusted)).toBe(
			false
		);
		expect(isTrustedHttps('192.168.1.10', headers({}), trusted)).toBe(false);
	});
});
