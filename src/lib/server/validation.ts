import { z } from 'zod';
import { ITEM_STATUSES, MAX_ITEM_QUANTITY, type ItemStatus } from '../constants';
import { cleanName, cleanText } from '../scan-utils';
import { UserError } from './errors';

export const usernameSchema = z
	.string()
	.trim()
	.min(3, 'Username must be at least 3 characters.')
	.max(32, 'Username must be at most 32 characters.')
	.regex(/^[A-Za-z0-9._-]+$/, 'Username may only contain letters, numbers, dots, dashes and underscores.');

export const passwordSchema = z
	.string()
	.min(12, 'Password must be at least 12 characters.')
	.max(128, 'Password must be at most 128 characters.');

export const totpCodeSchema = z
	.string()
	.trim()
	.regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app.');

export const setupAccountSchema = z
	.object({
		username: usernameSchema,
		password: passwordSchema,
		confirmPassword: z.string()
	})
	.refine((data) => data.password === data.confirmPassword, {
		message: 'Passwords do not match.',
		path: ['confirmPassword']
	});

export const locationNameSchema = z
	.string()
	.trim()
	.min(1, 'Name is required.')
	.max(60, 'Name must be at most 60 characters.')
	.transform(cleanName)
	.refine((value) => value.length > 0, 'Name is required.');

export const categoryNameSchema = z
	.string()
	.trim()
	.min(1, 'Name is required.')
	.max(40, 'Name must be at most 40 characters.')
	.transform(cleanName)
	.refine((value) => value.length > 0, 'Name is required.');

const optionalIdSchema = z
	.string()
	.transform((value) => {
		const trimmed = value.trim();
		return trimmed === '' ? null : trimmed;
	})
	.pipe(z.string().max(64, 'Invalid reference.').nullable());

function optionalText(max: number) {
	return z
		.string()
		.transform((value) => cleanText(value))
		.pipe(z.string().max(max, `Field must be at most ${max} characters.`));
}

const itemQuantityError = `Quantity must be a whole number between 1 and ${MAX_ITEM_QUANTITY}.`;

const quantitySchema = z
	.string()
	.trim()
	.min(1, 'Quantity is required.')
	.regex(/^\d{1,6}$/, itemQuantityError)
	.transform((value) => Number(value))
	.refine((value) => Number.isInteger(value) && value >= 1 && value <= MAX_ITEM_QUANTITY, {
		message: itemQuantityError
	});

export const itemFormSchema = z.object({
	name: z
		.string()
		.trim()
		.min(1, 'Name is required.')
		.max(120, 'Name must be at most 120 characters.')
		.transform(cleanName)
		.refine((value) => value.length > 0, 'Name is required.'),
	quantity: quantitySchema,
	categoryId: z.string().trim().min(1, 'Category is required.').max(64),
	status: z.enum(ITEM_STATUSES as unknown as [ItemStatus, ...ItemStatus[]], {
		error: 'Please choose a valid status.'
	}),
	usageLocationId: optionalIdSchema,
	storageLocationId: optionalIdSchema,
	parentItemId: optionalIdSchema,
	manufacturer: optionalText(100),
	model: optionalText(100),
	serialNumber: optionalText(120),
	barcode: optionalText(200),
	notes: optionalText(5000)
});

export type ItemInput = z.infer<typeof itemFormSchema>;

export function firstIssue(error: z.ZodError): string {
	return error.issues[0]?.message ?? 'Invalid input.';
}

export function parseWithSchema<T>(schema: z.ZodType<T>, input: unknown): T {
	const parsed = schema.safeParse(input);
	if (!parsed.success) throw new UserError(firstIssue(parsed.error));
	return parsed.data;
}

export interface RawItemFormValues {
	name: string;
	quantity: string;
	categoryId: string;
	status: string;
	usageLocationId: string;
	storageLocationId: string;
	parentItemId: string;
	manufacturer: string;
	model: string;
	serialNumber: string;
	barcode: string;
	notes: string;
}

export function extractItemRaw(formData: FormData): RawItemFormValues {
	const get = (key: string): string => {
		const value = formData.get(key);
		return typeof value === 'string' ? value : '';
	};
	return {
		name: get('name'),
		quantity: get('quantity'),
		categoryId: get('categoryId'),
		status: get('status'),
		usageLocationId: get('usageLocationId'),
		storageLocationId: get('storageLocationId'),
		parentItemId: get('parentItemId'),
		manufacturer: get('manufacturer'),
		model: get('model'),
		serialNumber: get('serialNumber'),
		barcode: get('barcode'),
		notes: get('notes')
	};
}

export function parseItemFormData(formData: FormData): ItemInput {
	return parseWithSchema(itemFormSchema, extractItemRaw(formData));
}

export function parseOptionalNonNegativeInt(value: unknown, max = 10000): number | null {
	if (typeof value !== 'string' || !/^\d{1,5}$/.test(value.trim())) return null;
	const n = Number(value.trim());
	return Number.isInteger(n) && n >= 0 && n <= max ? n : null;
}
