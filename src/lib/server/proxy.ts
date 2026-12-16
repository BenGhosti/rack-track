export type ClientIpHeader = 'x-real-ip' | 'cf-connecting-ip' | 'x-forwarded-for';

export interface ParsedIp {
	version: 4 | 6;
	bytes: number[];
}

export interface Cidr {
	raw: string;
	version: 4 | 6;
	bytes: number[];
	prefix: number;
}

type HeaderReader = { get(name: string): string | null };

function parseIpv4(input: string): number[] | null {
	const parts = input.split('.');
	if (parts.length !== 4) return null;
	const bytes: number[] = [];
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith('0'))) return null;
		const n = Number(part);
		if (n > 255) return null;
		bytes.push(n);
	}
	return bytes;
}

function parseIpv6(input: string): number[] | null {
	let ip = input;
	if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
	const zone = ip.indexOf('%');
	if (zone !== -1) ip = ip.slice(0, zone);
	if (!ip.includes(':')) return null;

	// Convert an embedded IPv4 tail (e.g. ::ffff:192.168.1.1) into two hex groups.
	if (ip.includes('.')) {
		const lastColon = ip.lastIndexOf(':');
		if (lastColon === -1) return null;
		const v4 = parseIpv4(ip.slice(lastColon + 1));
		if (!v4) return null;
		const hi = ((v4[0] << 8) | v4[1]).toString(16);
		const lo = ((v4[2] << 8) | v4[3]).toString(16);
		ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
	}

	const halves = ip.split('::');
	if (halves.length > 2) return null;
	let groups: string[];
	if (halves.length === 2) {
		const left = halves[0] ? halves[0].split(':') : [];
		const right = halves[1] ? halves[1].split(':') : [];
		if (left.length + right.length >= 8) return null;
		groups = [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
	} else {
		groups = ip.split(':');
		if (groups.length !== 8) return null;
	}

	const bytes: number[] = [];
	for (const group of groups) {
		if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
		const value = parseInt(group, 16);
		bytes.push((value >> 8) & 0xff, value & 0xff);
	}
	return bytes;
}

/** Parse IPv4 / IPv6 (including IPv4-mapped IPv6) into bytes. Returns null if invalid. */
export function parseIp(input: string): ParsedIp | null {
	if (typeof input !== 'string') return null;
	let ip = input.trim();
	if (!ip) return null;
	if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);

	if (!ip.includes(':')) {
		const bytes = parseIpv4(ip);
		return bytes ? { version: 4, bytes } : null;
	}

	const bytes = parseIpv6(ip);
	if (!bytes) return null;

	// Normalize IPv4-mapped IPv6 (::ffff:a.b.c.d) to IPv4.
	if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
		return { version: 4, bytes: bytes.slice(12) };
	}
	return { version: 6, bytes };
}

/** Canonical textual representation (RFC 5952 compression for IPv6). */
export function canonicalIp(input: ParsedIp | string): string {
	const parsed = typeof input === 'string' ? parseIp(input) : input;
	if (!parsed) return 'invalid';
	if (parsed.version === 4) return parsed.bytes.join('.');

	const groups: number[] = [];
	for (let i = 0; i < 16; i += 2) groups.push((parsed.bytes[i] << 8) | parsed.bytes[i + 1]);

	// Longest run of >= 2 zero groups.
	let bestStart = -1;
	let bestLength = 0;
	for (let i = 0; i < 8; ) {
		if (groups[i] !== 0) {
			i++;
			continue;
		}
		let j = i;
		while (j < 8 && groups[j] === 0) j++;
		if (j - i > bestLength && j - i >= 2) {
			bestStart = i;
			bestLength = j - i;
		}
		i = j;
	}

	const hex = groups.map((g) => g.toString(16));
	if (bestStart === -1) return hex.join(':');
	const left = hex.slice(0, bestStart).join(':');
	const right = hex.slice(bestStart + bestLength).join(':');
	return `${left}::${right}`;
}

export function parseCidr(raw: string): Cidr {
	const trimmed = raw.trim();
	const parts = trimmed.split('/');
	if (parts.length > 2 || !parts[0]) throw new Error(`Invalid CIDR: "${raw}"`);
	const parsed = parseIp(parts[0]);
	if (!parsed) throw new Error(`Invalid IP in CIDR: "${raw}"`);
	const max = parsed.version === 4 ? 32 : 128;
	let prefix = max;
	if (parts.length === 2) {
		if (!/^\d{1,3}$/.test(parts[1])) throw new Error(`Invalid prefix in CIDR: "${raw}"`);
		prefix = Number(parts[1]);
		if (prefix < 0 || prefix > max) throw new Error(`Prefix out of range in CIDR: "${raw}"`);
	}
	return { raw: trimmed, version: parsed.version, bytes: parsed.bytes, prefix };
}

export function parseCidrList(value: string | undefined | null): Cidr[] {
	if (!value) return [];
	return value
		.split(',')
		.map((entry) => entry.trim())
		.filter(Boolean)
		.map(parseCidr);
}

export function ipInCidr(ip: ParsedIp, cidr: Cidr): boolean {
	if (ip.version !== cidr.version) return false;
	let remaining = cidr.prefix;
	for (let i = 0; i < ip.bytes.length && remaining > 0; i++) {
		const bits = Math.min(8, remaining);
		const mask = bits === 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
		if ((ip.bytes[i] & mask) !== (cidr.bytes[i] & mask)) return false;
		remaining -= bits;
	}
	return true;
}

export function isTrustedAddress(ip: ParsedIp, trusted: Cidr[]): boolean {
	return trusted.some((cidr) => ipInCidr(ip, cidr));
}

export function isLoopbackIp(ip: ParsedIp): boolean {
	if (ip.version === 4) return ip.bytes[0] === 127;
	return ip.bytes.slice(0, 15).every((b) => b === 0) && ip.bytes[15] === 1;
}

/**
 * Resolve the effective client IP.
 *
 * Forwarding headers are only honored when the socket peer itself is listed in
 * `trusted`. Untrusted peers always yield their own address, so direct LAN
 * clients cannot spoof X-Real-IP / CF-Connecting-IP / X-Forwarded-For.
 */
export function resolveClientIp(
	peerIp: string,
	headers: HeaderReader,
	trusted: Cidr[],
	header: ClientIpHeader
): string {
	const peer = parseIp(peerIp);
	if (!peer) return 'invalid';
	const peerCanonical = canonicalIp(peer);
	if (!isTrustedAddress(peer, trusted)) return peerCanonical;

	if (header === 'x-forwarded-for') {
		const raw = headers.get('x-forwarded-for');
		if (!raw) return peerCanonical;
		const entries = raw
			.split(',')
			.map((entry) => entry.trim())
			.filter(Boolean);
		for (let i = entries.length - 1; i >= 0; i--) {
			const candidate = parseIp(entries[i]);
			if (!candidate) continue;
			if (!isTrustedAddress(candidate, trusted)) return canonicalIp(candidate);
		}
		return peerCanonical;
	}

	const raw = headers.get(header);
	if (!raw) return peerCanonical;
	const first = raw.split(',')[0]?.trim();
	const candidate = first ? parseIp(first) : null;
	return candidate ? canonicalIp(candidate) : peerCanonical;
}

/** True only when a trusted proxy terminated TLS in front of the app. */
export function isTrustedHttps(peerIp: string, headers: HeaderReader, trusted: Cidr[]): boolean {
	const peer = parseIp(peerIp);
	if (!peer || !isTrustedAddress(peer, trusted)) return false;
	const proto = headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
	return proto === 'https';
}

export function isLoopbackAddress(ip: string): boolean {
	const parsed = parseIp(ip);
	return parsed ? isLoopbackIp(parsed) : false;
}
