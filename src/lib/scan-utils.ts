import { ITEM_ID_ALPHABET, ITEM_ID_LENGTH } from './constants';

/** Case- and diacritic-insensitive text used for search and uniqueness checks. */
export function normalizeSearchText(value: string): string {
	return value
		.toLowerCase()
		.replace(/ß/g, 'ss')
		.normalize('NFKD')
		.replace(/\p{Diacritic}/gu, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/** Trim + collapse whitespace for display names. */
export function cleanName(value: string): string {
	return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/** Strip invisible control characters and normalize line endings. */
export function cleanText(value: string): string {
	return value
		.replace(/\r\n?/g, '\n')
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
		.trim();
}

/** Format a stored 12-character item ID as XXXX-XXXX-XXXX for display. */
export function formatItemId(id: string): string {
	if (id.length !== ITEM_ID_LENGTH) return id;
	return `${id.slice(0, 4)}-${id.slice(4, 8)}-${id.slice(8, 12)}`;
}

const ID_PATTERN = new RegExp(`^[${ITEM_ID_ALPHABET}]{${ITEM_ID_LENGTH}}$`);

export function isValidItemId(value: string): boolean {
	return ID_PATTERN.test(value);
}

/** Normalize user input (dashes, spaces, lowercase) into a candidate item ID. */
export function normalizeItemIdInput(value: string): string {
	return value.toUpperCase().replace(/[\s-]+/g, '');
}

/**
 * Extract an item ID from a label URL (https://host/i/<id>) or a raw/grouped ID.
 * Only URLs on the configured public origin are treated as label URLs.
 */
export function extractItemIdFromScan(raw: string, publicOrigin: string): string | null {
	const value = raw.trim();
	if (!value) return null;

	if (/^https?:\/\//i.test(value)) {
		try {
			const url = new URL(value);
			const origin = new URL(publicOrigin);
			if (url.origin !== origin.origin) return null;
			const match = /^\/i\/([^/]+)\/?$/i.exec(url.pathname);
			if (!match) return null;
			const candidate = normalizeItemIdInput(match[1]);
			return isValidItemId(candidate) ? candidate : null;
		} catch {
			return null;
		}
	}

	const candidate = normalizeItemIdInput(value);
	return isValidItemId(candidate) ? candidate : null;
}

/** Exact barcode variants including EAN-13 <-> UPC-A leading-zero equivalence. */
export function barcodeVariants(code: string): string[] {
	const base = code.trim();
	if (!base) return [];
	const variants = new Set<string>([base]);
	if (/^\d{13}$/.test(base) && base.startsWith('0')) variants.add(base.slice(1));
	if (/^\d{12}$/.test(base)) variants.add(`0${base}`);
	return [...variants];
}

/** Only allow same-origin relative redirect targets. */
export function safeRedirect(target: string | null | undefined, fallback = '/'): string {
	if (!target || typeof target !== 'string') return fallback;
	if (!target.startsWith('/') || target.startsWith('//') || target.includes('\\')) return fallback;
	if (/[\u0000-\u001f\u007f]/.test(target)) return fallback;
	try {
		const url = new URL(target, 'http://racktrack.invalid');
		if (url.origin !== 'http://racktrack.invalid') return fallback;
		return `${url.pathname}${url.search}${url.hash}`;
	} catch {
		return fallback;
	}
}

/** Format a stored item ID as a label URL. */
export function labelUrl(publicOrigin: string, id: string): string {
	return `${publicOrigin.replace(/\/+$/, '')}/i/${id}`;
}

export function formatItemIdInput(value: string): string {
	return formatItemId(normalizeItemIdInput(value));
}
