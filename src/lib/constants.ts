export const ITEM_STATUSES = ['in_use', 'stored', 'defective', 'retired'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const STATUS_LABELS: Record<ItemStatus, string> = {
	in_use: 'In Use',
	stored: 'Stored',
	defective: 'Defective',
	retired: 'Retired'
};

export function isItemStatus(value: unknown): value is ItemStatus {
	return typeof value === 'string' && (ITEM_STATUSES as readonly string[]).includes(value);
}

/** Crockford Base32 alphabet (no I, L, O, U). */
export const ITEM_ID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const ITEM_ID_LENGTH = 12;
export const RECOVERY_ALPHABET = ITEM_ID_ALPHABET;

export const MAX_IMAGES_PER_ITEM = 8;
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
export const ITEM_IMAGE_MAX_DIMENSION = 2560;
export const ITEM_IMAGE_THUMB_DIMENSION = 480;
export const ITEM_IMAGE_WEBP_QUALITY = 90;
export const ITEM_IMAGE_THUMB_WEBP_QUALITY = 78;
export const MAX_ITEM_QUANTITY = 999999;

export const MAX_CHAT_MESSAGE_LENGTH = 8000;
export const MAX_CHAT_IMAGES_PER_MESSAGE = 4;
export const MAX_CHAT_IMAGE_BYTES = 6 * 1024 * 1024;
export const CHAT_IMAGE_MAX_DIMENSION = 2560;
export const CHAT_IMAGE_WEBP_QUALITY = 90;
export const MAX_CHAT_HISTORY_MESSAGES = 20;
export const MAX_CHAT_HISTORY_CHARS = 60000;
export const MAX_AI_TOOL_ROUNDS = 16;
export const MAX_AI_TOOL_RESULT_CHARS = 60000;
export const AI_PROVIDER_TIMEOUT_MS = 60_000;
export const AI_CONFIRMATION_TTL_MS = 24 * 60 * 60 * 1000;

export const ITEM_SORTS = ['updated', 'name', 'status', 'newest'] as const;
export type ItemSort = (typeof ITEM_SORTS)[number];

export const ITEM_SORT_LABELS: Record<ItemSort, string> = {
	updated: 'Recently updated',
	name: 'Name A–Z',
	status: 'Status',
	newest: 'Newest first'
};

export const APP_NAME = 'RackTrack';
