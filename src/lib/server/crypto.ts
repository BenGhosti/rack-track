import {
	createHash,
	randomBytes,
	randomInt,
	timingSafeEqual
} from 'node:crypto';
import { hash, verify, type Options } from '@node-rs/argon2';
import { ITEM_ID_ALPHABET, ITEM_ID_LENGTH, RECOVERY_ALPHABET } from '../constants';

// Argon2id = 2 (the Rust binding exposes Algorithm as an ambient const enum,
// which cannot be referenced at runtime with verbatimModuleSyntax enabled).
const ARGON_OPTIONS: Options = {
	algorithm: 2,
	memoryCost: 65536,
	timeCost: 3,
	parallelism: 1,
	outputLen: 32
};

export function randomToken(bytes = 32): string {
	return randomBytes(bytes).toString('base64url');
}

export function newUuid(): string {
	return crypto.randomUUID();
}

export function sha256Hex(value: string | Uint8Array): string {
	return createHash('sha256').update(value).digest('hex');
}

/** Constant-time string comparison (hashing first avoids length leaks). */
export function timingSafeEqualString(a: string, b: string): boolean {
	const left = createHash('sha256').update(a).digest();
	const right = createHash('sha256').update(b).digest();
	return timingSafeEqual(left, right);
}

export async function hashPassword(password: string): Promise<string> {
	return hash(password, ARGON_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
	try {
		return await verify(passwordHash, password, ARGON_OPTIONS);
	} catch {
		return false;
	}
}

let dummyHashPromise: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
	if (!dummyHashPromise) {
		dummyHashPromise = hashPassword('racktrack-dummy-password-for-timing');
	}
	return dummyHashPromise;
}

/** Burn comparable CPU time when a username does not exist. */
export async function verifyDummyPassword(password: string): Promise<void> {
	const dummy = await getDummyHash();
	await verifyPassword(dummy, password);
}

function randomFromAlphabet(alphabet: string): string {
	let out = '';
	for (let i = 0; i < 12; i++) out += alphabet[randomInt(0, alphabet.length)];
	return out;
}

export function generateRawRecoveryCode(): string {
	return randomFromAlphabet(RECOVERY_ALPHABET);
}

export function formatRecoveryCode(raw: string): string {
	return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

/** Normalize user-entered recovery codes (case, dashes, Crockford ambiguities). */
export function normalizeRecoveryCode(input: string): string {
	return input
		.toUpperCase()
		.replace(/[^0-9A-Z]/g, '')
		.replace(/[IL]/g, '1')
		.replace(/O/g, '0');
}

export async function generateRecoveryCodes(count = 10): Promise<{
	codes: string[];
	hashes: string[];
}> {
	const codes: string[] = [];
	const hashes: string[] = [];
	for (let i = 0; i < count; i++) {
		const raw = generateRawRecoveryCode();
		codes.push(formatRecoveryCode(raw));
		hashes.push(await hashPassword(raw));
	}
	return { codes, hashes };
}

export async function verifyRecoveryCodeHash(
	passwordHash: string,
	rawNormalized: string
): Promise<boolean> {
	try {
		return await verify(passwordHash, rawNormalized, ARGON_OPTIONS);
	} catch {
		return false;
	}
}

export function generateItemId(): string {
	let out = '';
	for (let i = 0; i < ITEM_ID_LENGTH; i++) {
		out += ITEM_ID_ALPHABET[randomInt(0, ITEM_ID_ALPHABET.length)];
	}
	return out;
}

/** Format a random UUID-like ID for non-item entities. */
export function newEntityId(prefix: string): string {
	return `${prefix}_${randomBytes(12).toString('hex')}`;
}
