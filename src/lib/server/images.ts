import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
	ITEM_IMAGE_MAX_DIMENSION,
	ITEM_IMAGE_THUMB_DIMENSION,
	ITEM_IMAGE_THUMB_WEBP_QUALITY,
	ITEM_IMAGE_WEBP_QUALITY,
	MAX_IMAGES_PER_ITEM,
	MAX_IMAGE_BYTES
} from '../constants';
import type { AppConfig } from './config';
import { newUuid } from './crypto';
import { nowIso, type Db } from './db';
import { UserError } from './errors';

export interface ItemImageRecord {
	id: string;
	itemId: string;
	isCover: boolean;
	width: number;
	height: number;
	createdAt: string;
}

interface ImageRow {
	id: string;
	item_id: string;
	file_key: string;
	is_cover: number;
	width: number;
	height: number;
	created_at: string;
}

const ALLOWED_INPUT_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif', 'avif']);
const MAX_INPUT_PIXELS = 40_000_000;

function mapImage(row: ImageRow): ItemImageRecord {
	return {
		id: row.id,
		itemId: row.item_id,
		isCover: row.is_cover === 1,
		width: row.width,
		height: row.height,
		createdAt: row.created_at
	};
}

export function itemImageDir(config: AppConfig, itemId: string): string {
	return path.join(config.uploadsDir, 'items', itemId);
}

export function imageFilePath(
	config: AppConfig,
	itemId: string,
	imageId: string,
	variant: 'full' | 'thumb'
): string {
	// IDs come from the database/UUID generator, never from user-controlled paths.
	if (!/^[A-Za-z0-9_-]+$/.test(itemId) || !/^[A-Za-z0-9_-]+$/.test(imageId)) {
		throw new Error('Invalid image path components');
	}
	return path.join(itemImageDir(config, itemId), `${imageId}-${variant}.webp`);
}

function removeFilesQuietly(paths: string[]): void {
	for (const file of paths) {
		try {
			fs.rmSync(file, { force: true });
		} catch {
			// ignore cleanup failures
		}
	}
}

function tryRemoveEmptyItemDir(config: AppConfig, itemId: string): void {
	try {
		const dir = itemImageDir(config, itemId);
		if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
	} catch {
		// ignore
	}
}

export function countItemImages(db: Db, itemId: string): number {
	return (
		db.prepare('SELECT COUNT(*) AS count FROM item_images WHERE item_id = ?').get(itemId) as {
			count: number;
		}
	).count;
}

export async function saveItemImage(
	db: Db,
	config: AppConfig,
	itemId: string,
	buffer: Buffer
): Promise<ItemImageRecord> {
	const item = db.prepare('SELECT 1 AS ok FROM items WHERE id = ?').get(itemId);
	if (!item) throw new UserError('Item not found.');
	if (!buffer || buffer.length === 0) throw new UserError('The uploaded file is empty.');
	if (buffer.length > MAX_IMAGE_BYTES) {
		throw new UserError('Photo is too large. Maximum size is 12 MB per photo.');
	}
	if (countItemImages(db, itemId) >= MAX_IMAGES_PER_ITEM) {
		throw new UserError(`An item can have at most ${MAX_IMAGES_PER_ITEM} photos.`);
	}

	let format: string | undefined;
	let inputWidth = 0;
	let inputHeight = 0;
	try {
		const meta = await sharp(buffer, {
			limitInputPixels: MAX_INPUT_PIXELS,
			failOn: 'error',
			animated: false
		}).metadata();
		format = meta.format;
		inputWidth = meta.width ?? 0;
		inputHeight = meta.height ?? 0;
		if (!format || !ALLOWED_INPUT_FORMATS.has(format)) {
			throw new UserError('Unsupported image format. Please use JPEG, PNG, WebP or HEIC photos.');
		}
		if (!inputWidth || !inputHeight || inputWidth * inputHeight > MAX_INPUT_PIXELS) {
			throw new UserError('Photo dimensions are not supported.');
		}
	} catch (error) {
		if (error instanceof UserError) throw error;
		throw new UserError('Unsupported or invalid image file.');
	}

	let fullBuffer: Buffer;
	let thumbBuffer: Buffer;
	let width = 0;
	let height = 0;
	try {
		const full = await sharp(buffer, {
			limitInputPixels: MAX_INPUT_PIXELS,
			failOn: 'error',
			animated: false
		})
			.rotate()
			.resize({
				width: ITEM_IMAGE_MAX_DIMENSION,
				height: ITEM_IMAGE_MAX_DIMENSION,
				fit: 'inside',
				withoutEnlargement: true
			})
			.webp({ quality: ITEM_IMAGE_WEBP_QUALITY, effort: 4 })
			.toBuffer({ resolveWithObject: true });
		fullBuffer = full.data;
		width = full.info.width;
		height = full.info.height;

		thumbBuffer = await sharp(buffer, {
			limitInputPixels: MAX_INPUT_PIXELS,
			failOn: 'error',
			animated: false
		})
			.rotate()
			.resize({
				width: ITEM_IMAGE_THUMB_DIMENSION,
				height: ITEM_IMAGE_THUMB_DIMENSION,
				fit: 'inside',
				withoutEnlargement: true
			})
			.webp({ quality: ITEM_IMAGE_THUMB_WEBP_QUALITY, effort: 4 })
			.toBuffer();
	} catch (error) {
		if (error instanceof UserError) throw error;
		throw new UserError('Could not process this image. The file may be corrupt or unsupported.');
	}

	const imageId = newUuid();
	const dir = itemImageDir(config, itemId);
	const fullPath = imageFilePath(config, itemId, imageId, 'full');
	const thumbPath = imageFilePath(config, itemId, imageId, 'thumb');
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	try {
		fs.writeFileSync(fullPath, fullBuffer, { mode: 0o600, flag: 'wx' });
		fs.writeFileSync(thumbPath, thumbBuffer, { mode: 0o600, flag: 'wx' });
	} catch (error) {
		removeFilesQuietly([fullPath, thumbPath]);
		console.error('[RackTrack] Failed to write image files:', error);
		throw new UserError('Could not store the photo.');
	}

	try {
		const insert = db.transaction((): ItemImageRecord => {
			if (!db.prepare('SELECT 1 AS ok FROM items WHERE id = ?').get(itemId)) {
				throw new UserError('Item not found.');
			}
			const count = countItemImages(db, itemId);
			if (count >= MAX_IMAGES_PER_ITEM) {
				throw new UserError(`An item can have at most ${MAX_IMAGES_PER_ITEM} photos.`);
			}
			const now = nowIso();
			db.prepare(
				`INSERT INTO item_images (id, item_id, file_key, is_cover, width, height, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`
			).run(imageId, itemId, imageId, count === 0 ? 1 : 0, width, height, now);
			db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(now, itemId);
			return {
				id: imageId,
				itemId,
				isCover: count === 0,
				width,
				height,
				createdAt: now
			};
		});
		return insert();
	} catch (error) {
		removeFilesQuietly([fullPath, thumbPath]);
		if (error instanceof UserError) throw error;
		console.error('[RackTrack] Failed to register image:', error);
		throw new UserError('Could not store the photo.');
	}
}

export function getImageRecord(db: Db, imageId: string): ItemImageRecord | null {
	const row = db.prepare('SELECT * FROM item_images WHERE id = ?').get(imageId) as
		| ImageRow
		| undefined;
	return row ? mapImage(row) : null;
}

export function listItemImages(db: Db, itemId: string): ItemImageRecord[] {
	const rows = db
		.prepare(
			'SELECT * FROM item_images WHERE item_id = ? ORDER BY is_cover DESC, created_at ASC, id ASC'
		)
		.all(itemId) as ImageRow[];
	return rows.map(mapImage);
}

export function deleteItemImage(
	db: Db,
	config: AppConfig,
	itemId: string,
	imageId: string
): void {
	const row = db
		.prepare('SELECT * FROM item_images WHERE id = ? AND item_id = ?')
		.get(imageId, itemId) as ImageRow | undefined;
	if (!row) throw new UserError('Photo not found.');

	const remove = db.transaction(() => {
		db.prepare('DELETE FROM item_images WHERE id = ? AND item_id = ?').run(imageId, itemId);
		const now = nowIso();
		if (row.is_cover === 1) {
			const next = db
				.prepare(
					`SELECT id FROM item_images WHERE item_id = ?
					 ORDER BY created_at ASC, id ASC LIMIT 1`
				)
				.get(itemId) as { id: string } | undefined;
			if (next) {
				db.prepare('UPDATE item_images SET is_cover = 1 WHERE id = ?').run(next.id);
			}
		}
		db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(now, itemId);
	});
	remove();

	removeFilesQuietly([
		imageFilePath(config, itemId, imageId, 'full'),
		imageFilePath(config, itemId, imageId, 'thumb')
	]);
	tryRemoveEmptyItemDir(config, itemId);
}

export function setCoverImage(db: Db, itemId: string, imageId: string): void {
	const row = db
		.prepare('SELECT id FROM item_images WHERE id = ? AND item_id = ?')
		.get(imageId, itemId);
	if (!row) throw new UserError('Photo not found.');
	const update = db.transaction(() => {
		db.prepare(
			'UPDATE item_images SET is_cover = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE item_id = ?'
		).run(imageId, itemId);
		db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(nowIso(), itemId);
	});
	update();
}

export function removeImageFiles(
	config: AppConfig,
	itemId: string,
	imageIds: string[]
): void {
	const files: string[] = [];
	for (const imageId of imageIds) {
		files.push(imageFilePath(config, itemId, imageId, 'full'));
		files.push(imageFilePath(config, itemId, imageId, 'thumb'));
	}
	removeFilesQuietly(files);
	tryRemoveEmptyItemDir(config, itemId);
}
