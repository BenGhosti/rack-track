import { describe, expect, it } from 'vitest';
import {
	barcodeVariants,
	cleanName,
	cleanText,
	extractItemIdFromScan,
	formatItemId,
	isValidItemId,
	labelUrl,
	normalizeItemIdInput,
	normalizeSearchText,
	safeRedirect
} from '../../src/lib/scan-utils';

describe('text helpers', () => {
	it('normalizes search text for case, accents and whitespace', () => {
		expect(normalizeSearchText('  Müller   Straße  ')).toBe('muller strasse');
		expect(normalizeSearchText('DÉLL R720')).toBe('dell r720');
	});

	it('cleans display names and control characters', () => {
		expect(cleanName('\tDell   PowerEdge\nR720 ')).toBe('Dell PowerEdge R720');
		expect(cleanText('line1\r\nline2\u0000\u0007')).toBe('line1\nline2');
	});
});

describe('item IDs and label URLs', () => {
	const id = '7K3M9QX2AB4C';
	it('formats and validates IDs', () => {
		expect(formatItemId(id)).toBe('7K3M-9QX2-AB4C');
		expect(isValidItemId(id)).toBe(true);
		expect(isValidItemId('7K3M9QX2AB4I')).toBe(false); // I is not in Crockford alphabet
		expect(normalizeItemIdInput(' 7k3m-9qx2 ab4c ')).toBe(id);
	});

	it('extracts IDs from own label URLs and raw input only', () => {
		const origin = 'https://rack.example.com';
		expect(extractItemIdFromScan(labelUrl(origin, id), origin)).toBe(id);
		expect(extractItemIdFromScan(`${labelUrl(origin, id)}/`, origin)).toBe(id);
		expect(extractItemIdFromScan(`https://evil.example/i/${id}`, origin)).toBeNull();
		expect(extractItemIdFromScan('7K3M-9QX2-AB4C', origin)).toBe(id);
		// 13-digit EANs can never be a 12-character item ID; 12-digit UPC-A is checked as ID
		// first and then falls through to the barcode lookup in findItemsForScan.
		expect(extractItemIdFromScan('1234567890123', origin)).toBeNull();
		expect(extractItemIdFromScan('hello', origin)).toBeNull();
	});
});

describe('barcode and redirect helpers', () => {
	it('handles EAN-13 / UPC-A zero-padding equivalence', () => {
		expect(barcodeVariants('0123456789012')).toEqual(['0123456789012', '123456789012']);
		expect(barcodeVariants('123456789012')).toEqual(['123456789012', '0123456789012']);
		expect(barcodeVariants('ABC-123')).toEqual(['ABC-123']);
		expect(barcodeVariants('  ')).toEqual([]);
	});

	it('only allows same-origin relative redirect targets', () => {
		expect(safeRedirect('/items?q=test#top')).toBe('/items?q=test#top');
		expect(safeRedirect('//evil.example', '/')).toBe('/');
		expect(safeRedirect('https://evil.example', '/')).toBe('/');
		expect(safeRedirect('/\\evil.example', '/')).toBe('/');
		expect(safeRedirect('/ok\r\nLocation: x', '/')).toBe('/');
		expect(safeRedirect('', '/fallback')).toBe('/fallback');
		expect(safeRedirect(null, '/fallback')).toBe('/fallback');
	});
});
