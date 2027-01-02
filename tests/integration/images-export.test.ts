import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ITEM_IMAGE_MAX_DIMENSION } from '../../src/lib/constants';
import { parseConfig, type AppConfig } from '../../src/lib/server/config';
import { closeDb, getDb } from '../../src/lib/server/db';
import { UserError } from '../../src/lib/server/errors';
import {
	buildCsv,
	buildExportPayload,
	buildZipArchive,
	csvCell,
	exportFiltersFromUrl
} from '../../src/lib/server/export';
import {
	deleteItemImage,
	imageFilePath,
	removeImageFiles,
	saveItemImage,
	setCoverImage
} from '../../src/lib/server/images';
import { createItem, deleteItem, emptyItemFilters, getItemDetail } from '../../src/lib/server/items';
import type { ItemInput } from '../../src/lib/server/validation';

let dir: string;
let config: AppConfig;

function input(overrides: Partial<ItemInput> = {}): ItemInput {
	return {
		name: 'Test Item',
		quantity: 1,
		categoryId: 'cat_other',
		status: 'stored',
		usageLocationId: null,
		storageLocationId: null,
		parentItemId: null,
		manufacturer: '',
		model: '',
		serialNumber: '',
		barcode: '',
		notes: '',
		...overrides
	};
}

async function jpegBuffer(width = 40, height = 30, exif = false): Promise<Buffer> {
	let pipeline = sharp({
		create: { width, height, channels: 3, background: { r: 20, g: 180, b: 160 } }
	}).jpeg();
	if (exif) {
		pipeline = pipeline.withMetadata({
			exif: { IFD0: { Copyright: 'RackTrackSecretEXIF', ImageDescription: 'GPS-TEST' } }
		});
	}
	return pipeline.toBuffer();
}

async function collect(stream: NodeJS.ReadableStream): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	return Buffer.concat(chunks);
}

beforeEach(() => {
	closeDb();
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'racktrack-img-'));
	process.env.DATA_DIR = dir;
	process.env.NODE_ENV = 'test';
	process.env.PUBLIC_ORIGIN = 'http://localhost:5173';
	process.env.TRUSTED_PROXIES = '';
	config = parseConfig(process.env);
	getDb();
});

afterEach(() => {
	closeDb();
	delete process.env.DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

describe('photo pipeline', () => {
	it('re-encodes images to WebP, strips metadata, manages covers and files', async () => {
		const db = getDb();
		const itemId = createItem(db, input({ name: 'Photo Server' }));
		const source = await jpegBuffer(40, 30, true);
		const sourceMeta = await sharp(source).metadata();
		expect(sourceMeta.exif).toBeTruthy();
		expect(sourceMeta.format).toBe('jpeg');

		const first = await saveItemImage(db, config, itemId, source);
		expect(first.isCover).toBe(true);
		expect(first.width).toBe(40);
		expect(first.height).toBe(30);

		const fullPath = imageFilePath(config, itemId, first.id, 'full');
		const thumbPath = imageFilePath(config, itemId, first.id, 'thumb');
		expect(fs.existsSync(fullPath)).toBe(true);
		expect(fs.existsSync(thumbPath)).toBe(true);
		const outputMeta = await sharp(fs.readFileSync(fullPath)).metadata();
		expect(outputMeta.format).toBe('webp');
		expect(outputMeta.exif).toBeUndefined();
		expect(outputMeta.width).toBe(40);
		expect(outputMeta.height).toBe(30);

		const secondBuffer = await sharp({
			create: { width: 20, height: 10, channels: 3, background: '#ff0000' }
		})
			.png()
			.toBuffer();
		const second = await saveItemImage(db, config, itemId, secondBuffer);
		expect(second.isCover).toBe(false);

		setCoverImage(db, itemId, second.id);
		let detail = getItemDetail(db, itemId)!;
		expect(detail.images[0].id).toBe(second.id);
		expect(detail.images[0].isCover).toBe(true);
		expect(detail.images[1].isCover).toBe(false);
		expect(detail.coverImageId).toBe(second.id);

		// Deleting the cover promotes the remaining photo.
		deleteItemImage(db, config, itemId, second.id);
		expect(fs.existsSync(imageFilePath(config, itemId, second.id, 'full'))).toBe(false);
		expect(fs.existsSync(imageFilePath(config, itemId, second.id, 'thumb'))).toBe(false);
		detail = getItemDetail(db, itemId)!;
		expect(detail.images).toHaveLength(1);
		expect(detail.images[0].id).toBe(first.id);
		expect(detail.images[0].isCover).toBe(true);

		// Deleting the last photo removes the item's upload directory.
		deleteItemImage(db, config, itemId, first.id);
		expect(fs.existsSync(path.join(config.uploadsDir, 'items', itemId))).toBe(false);
	});

	it('retains high-resolution detail in full-size item photos', async () => {
		const db = getDb();
		const itemId = createItem(db, input({ name: 'Hi-Res Photo Item' }));
		const source = await sharp({
			create: { width: 3000, height: 1500, channels: 3, background: { r: 30, g: 140, b: 200 } }
		})
			.jpeg({ quality: 92 })
			.toBuffer();
		const image = await saveItemImage(db, config, itemId, source);
		expect(image.width).toBe(ITEM_IMAGE_MAX_DIMENSION);
		expect(image.height).toBe(ITEM_IMAGE_MAX_DIMENSION / 2);

		const fullMeta = await sharp(
			fs.readFileSync(imageFilePath(config, itemId, image.id, 'full'))
		).metadata();
		expect(fullMeta.format).toBe('webp');
		expect(fullMeta.width).toBe(ITEM_IMAGE_MAX_DIMENSION);
		expect(fullMeta.height).toBe(ITEM_IMAGE_MAX_DIMENSION / 2);

		const thumbMeta = await sharp(
			fs.readFileSync(imageFilePath(config, itemId, image.id, 'thumb'))
		).metadata();
		expect(thumbMeta.width).toBe(480);
		expect(thumbMeta.height).toBe(240);
	});

	it('rejects invalid uploads and enforces the photo limit and delete cleanup', async () => {
		const db = getDb();
		const itemId = createItem(db, input({ name: 'Limit Item' }));

		await expect(saveItemImage(db, config, itemId, Buffer.alloc(0))).rejects.toBeInstanceOf(UserError);
		await expect(
			saveItemImage(db, config, itemId, Buffer.from('not an image'))
		).rejects.toBeInstanceOf(UserError);
		await expect(
			saveItemImage(
				db,
				config,
				itemId,
				Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
			)
		).rejects.toBeInstanceOf(UserError);
		await expect(saveItemImage(db, config, 'MISSINGITEM', await jpegBuffer(8, 8))).rejects.toBeInstanceOf(
			UserError
		);

		const tiny = await sharp({
			create: { width: 8, height: 8, channels: 3, background: '#123456' }
		})
			.webp()
			.toBuffer();
		for (let i = 0; i < 8; i++) {
			await saveItemImage(db, config, itemId, tiny);
		}
		await expect(saveItemImage(db, config, itemId, tiny)).rejects.toThrow(/at most 8 photos/);

		const { imageIds } = deleteItem(db, itemId);
		expect(imageIds).toHaveLength(8);
		removeImageFiles(config, itemId, imageIds);
		expect(fs.existsSync(path.join(config.uploadsDir, 'items', itemId))).toBe(false);
	});
});

describe('exports', () => {
	it('escapes CSV safely and protects against formula injection', () => {
		expect(csvCell('plain')).toBe('plain');
		expect(csvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
		expect(csvCell('+123')).toBe("'+123");
		expect(csvCell('-1+1')).toBe("'-1+1");
		expect(csvCell('@cmd')).toBe("'@cmd");
		expect(csvCell('a;b')).toBe('"a;b"');
		expect(csvCell('say "hi"')).toBe('"say ""hi"""');
		expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
	});

	it('builds CSV, JSON payload and a ZIP with photos without leaking secrets', async () => {
		const db = getDb();
		const formulaId = createItem(
			db,
			input({
				name: '=HYPERLINK("http://evil")',
				quantity: 7,
				categoryId: 'cat_server',
				status: 'in_use',
				manufacturer: 'Dell; Inc',
				notes: 'Line 1\nLine "2"; end'
			})
		);
		createItem(
			db,
			input({
				name: 'Plain Cable',
				categoryId: 'cat_cables',
				status: 'stored',
				barcode: '0123456789012'
			})
		);
		const image = await saveItemImage(db, config, formulaId, await jpegBuffer(32, 32));

		const csv = buildCsv(db, emptyItemFilters());
		expect(csv.startsWith('\uFEFFID;Name;Category;Status;Quantity;')).toBe(true);
		expect(csv).toContain('"\'=HYPERLINK(""http://evil"")"');
		expect(csv).toContain(';Server;in_use;7;');
		expect(csv).toContain('"Dell; Inc"');
		expect(csv).toContain('"Line 1\nLine ""2""; end"');
		expect(csv.split('\r\n').filter(Boolean)).toHaveLength(3);

		// Filtered CSV via URL query.
		const filtered = buildCsv(db, exportFiltersFromUrl(new URL('http://x/api/export?format=csv&status=stored')));
		expect(filtered).toContain('Plain Cable');
		expect(filtered).not.toContain('HYPERLINK');

		const payload = buildExportPayload(db);
		expect(payload.items).toHaveLength(2);
		expect(payload.categories.length).toBeGreaterThanOrEqual(7);
		expect(payload.items.find((item) => item.id === formulaId)?.quantity).toBe(7);
		expect(payload.items.find((item) => item.id === formulaId)?.images[0].id).toBe(image.id);
		const json = JSON.stringify(payload);
		expect(json).not.toContain('password_hash');
		expect(json).not.toContain('totp_secret');
		expect(json).not.toContain('code_hash');

		const zip = buildZipArchive(db, config);
		const buffer = await collect(zip.stream);
		expect(buffer.subarray(0, 2).toString()).toBe('PK');
		const files = unzipSync(new Uint8Array(buffer));
		expect(Object.keys(files)).toEqual(
			expect.arrayContaining([
				'racktrack.json',
				'items.csv',
				'manifest.json',
				`photos/${formulaId}/${image.id}-full.webp`,
				`photos/${formulaId}/${image.id}-thumb.webp`
			])
		);
		const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8')) as {
			itemCount: number;
			photoCount: number;
		};
		expect(manifest.itemCount).toBe(2);
		expect(manifest.photoCount).toBe(2);
		const zippedJson = JSON.parse(Buffer.from(files['racktrack.json']).toString('utf8')) as {
			items: unknown[];
		};
		expect(zippedJson.items).toHaveLength(2);
		expect(files[`photos/${formulaId}/${image.id}-thumb.webp`].length).toBeGreaterThan(0);
	});
});
