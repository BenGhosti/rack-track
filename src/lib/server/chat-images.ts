import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
	CHAT_IMAGE_MAX_DIMENSION,
	CHAT_IMAGE_WEBP_QUALITY,
	MAX_CHAT_IMAGE_BYTES
} from '../constants';
import type { AppConfig } from './config';
import { UserError } from './errors';

const ALLOWED_INPUT_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif', 'avif']);
const MAX_INPUT_PIXELS = 40_000_000;

export interface ProcessedChatImage {
	buffer: Buffer;
	width: number;
	height: number;
}

function assertSafeId(value: string, label: string): void {
	if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error(`Invalid chat ${label}`);
}

export function chatImageDir(config: AppConfig, conversationId: string): string {
	assertSafeId(conversationId, 'conversation id');
	return path.join(config.uploadsDir, 'chat', conversationId);
}

export function chatImageFilePath(
	config: AppConfig,
	conversationId: string,
	imageId: string
): string {
	assertSafeId(imageId, 'image id');
	return path.join(chatImageDir(config, conversationId), `${imageId}.webp`);
}

function decodeImageDataUrl(dataUrl: string): Buffer {
	if (typeof dataUrl !== 'string') throw new UserError('Unsupported image upload.');
	const trimmed = dataUrl.trim();
	const maxEncodedLength = Math.ceil((MAX_CHAT_IMAGE_BYTES * 4) / 3) + 256;
	if (trimmed.length > maxEncodedLength) {
		throw new UserError('Photo is too large. Maximum size is 6 MB per photo.');
	}
	const comma = trimmed.indexOf(',');
	if (comma < 0) throw new UserError('Unsupported image upload.');
	const header = trimmed.slice(0, comma);
	if (!/^data:image\/[a-z0-9.+-]+;base64$/i.test(header)) {
		throw new UserError('Unsupported image upload.');
	}
	const base64 = trimmed.slice(comma + 1).replace(/\s+/g, '');
	if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
		throw new UserError('Unsupported image upload.');
	}
	if (Math.floor((base64.length * 3) / 4) > MAX_CHAT_IMAGE_BYTES) {
		throw new UserError('Photo is too large. Maximum size is 6 MB per photo.');
	}
	const buffer = Buffer.from(base64, 'base64');
	if (buffer.length === 0) throw new UserError('The uploaded image is empty.');
	return buffer;
}

/**
 * Validate an uploaded chat photo and normalize it to a bounded WebP image.
 * EXIF metadata (including GPS) is stripped by re-encoding with sharp.
 */
export async function processChatImageDataUrl(dataUrl: string): Promise<ProcessedChatImage> {
	const buffer = decodeImageDataUrl(dataUrl);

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
	} catch {
		throw new UserError('Unsupported or invalid image file.');
	}
	if (!format || !ALLOWED_INPUT_FORMATS.has(format)) {
		throw new UserError('Unsupported image format. Please use JPEG, PNG, WebP or HEIC photos.');
	}
	if (!inputWidth || !inputHeight || inputWidth * inputHeight > MAX_INPUT_PIXELS) {
		throw new UserError('Photo dimensions are not supported.');
	}

	try {
		const processed = await sharp(buffer, {
			limitInputPixels: MAX_INPUT_PIXELS,
			failOn: 'error',
			animated: false
		})
			.rotate()
			.resize({
				width: CHAT_IMAGE_MAX_DIMENSION,
				height: CHAT_IMAGE_MAX_DIMENSION,
				fit: 'inside',
				withoutEnlargement: true
			})
			.webp({ quality: CHAT_IMAGE_WEBP_QUALITY, effort: 4 })
			.toBuffer({ resolveWithObject: true });
		return {
			buffer: processed.data,
			width: processed.info.width,
			height: processed.info.height
		};
	} catch {
		throw new UserError('Could not process this image. The file may be corrupt or unsupported.');
	}
}

export function writeChatImageFile(
	config: AppConfig,
	conversationId: string,
	imageId: string,
	buffer: Buffer
): void {
	const dir = chatImageDir(config, conversationId);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	fs.writeFileSync(chatImageFilePath(config, conversationId, imageId), buffer, {
		mode: 0o600,
		flag: 'wx'
	});
}

export function removeChatImageFile(
	config: AppConfig,
	conversationId: string,
	imageId: string
): void {
	try {
		fs.rmSync(chatImageFilePath(config, conversationId, imageId), { force: true });
	} catch {
		// Best-effort cleanup.
	}
}

export function removeConversationImageDir(config: AppConfig, conversationId: string): void {
	try {
		fs.rmSync(chatImageDir(config, conversationId), { recursive: true, force: true });
	} catch {
		// Best-effort cleanup.
	}
}

export function readChatImageFile(
	config: AppConfig,
	conversationId: string,
	imageId: string
): Buffer {
	return fs.readFileSync(chatImageFilePath(config, conversationId, imageId));
}
