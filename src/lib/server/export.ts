import fs from 'node:fs';
import { PassThrough } from 'node:stream';
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
import type { AppConfig } from './config';
import { listCategories } from './categories';
import { nowIso, type Db } from './db';
import { imageFilePath, listItemImages } from './images';
import {
	emptyItemFilters,
	listAllItems,
	parseItemFilters,
	type ItemFilters
} from './items';
import { buildLocationPaths, listLocations } from './locations';

export interface ExportImage {
	id: string;
	isCover: boolean;
	width: number;
	height: number;
	createdAt: string;
	fullPath: string;
	thumbPath: string;
}

export interface ExportItem {
	id: string;
	name: string;
	quantity: number;
	category: string;
	status: string;
	usageLocation: string;
	storageLocation: string;
	installedIn: { id: string; name: string } | null;
	manufacturer: string;
	model: string;
	serialNumber: string;
	barcode: string;
	notes: string;
	createdAt: string;
	updatedAt: string;
	images: ExportImage[];
}

export interface ExportPayload {
	app: 'RackTrack';
	version: 1;
	exportedAt: string;
	categories: Array<{ id: string; name: string }>;
	locations: Array<{ id: string; name: string; parentId: string | null; path: string }>;
	items: ExportItem[];
}

export function buildExportPayload(db: Db): ExportPayload {
	const locations = listLocations(db);
	const locationPaths = buildLocationPaths(locations);
	const categories = listCategories(db).map((category) => ({
		id: category.id,
		name: category.name
	}));
	const items = listAllItems(db, { ...emptyItemFilters(), sort: 'name' });
	const payloadItems: ExportItem[] = items.map((item) => ({
		id: item.id,
		name: item.name,
		quantity: item.quantity,
		category: item.categoryName,
		status: item.status,
		usageLocation: item.usagePath,
		storageLocation: item.storagePath,
		installedIn: item.parentItemId
			? { id: item.parentItemId, name: item.parentName }
			: null,
		manufacturer: item.manufacturer,
		model: item.model,
		serialNumber: item.serialNumber,
		barcode: item.barcode,
		notes: item.notes,
		createdAt: item.createdAt,
		updatedAt: item.updatedAt,
		images: listItemImages(db, item.id).map((image) => ({
			id: image.id,
			isCover: image.isCover,
			width: image.width,
			height: image.height,
			createdAt: image.createdAt,
			fullPath: `photos/${item.id}/${image.id}-full.webp`,
			thumbPath: `photos/${item.id}/${image.id}-thumb.webp`
		}))
	}));
	return {
		app: 'RackTrack',
		version: 1,
		exportedAt: nowIso(),
		categories,
		locations: locations
			.map((location) => ({
				id: location.id,
				name: location.name,
				parentId: location.parentId,
				path: locationPaths.get(location.id) ?? location.name
			}))
			.sort((a, b) => a.path.localeCompare(b.path)),
		items: payloadItems
	};
}

/** Prevent spreadsheet formula injection and escape delimiters. */
export function csvCell(value: string | number | null | undefined): string {
	let text = value === null || value === undefined ? '' : String(value);
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	if (/[;"\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
	return text;
}

export const CSV_HEADER = [
	'ID',
	'Name',
	'Category',
	'Status',
	'Quantity',
	'Usage location',
	'Storage location',
	'Installed in',
	'Manufacturer',
	'Model',
	'Serial number',
	'Barcode',
	'Notes',
	'Image count',
	'Created',
	'Updated'
] as const;

export function buildCsv(db: Db, filters: ItemFilters = emptyItemFilters()): string {
	const items = listAllItems(db, filters);
	const lines: string[] = [CSV_HEADER.map(csvCell).join(';')];
	for (const item of items) {
		lines.push(
			[
				item.id,
				item.name,
				item.categoryName,
				item.status,
				item.quantity,
				item.usagePath,
				item.storagePath,
				item.parentItemId ? item.parentName : '',
				item.manufacturer,
				item.model,
				item.serialNumber,
				item.barcode,
				item.notes,
				item.imageCount,
				item.createdAt,
				item.updatedAt
			]
				.map(csvCell)
				.join(';')
		);
	}
	return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export interface ZipExport {
	stream: PassThrough;
	filename: string;
}

export function buildZipArchive(db: Db, config: AppConfig): ZipExport {
	const exportedAt = nowIso();
	const payload = { ...buildExportPayload(db), exportedAt };
	const csv = buildCsv(db, { ...emptyItemFilters(), sort: 'name' });
	const photoFiles: Array<{ itemId: string; imageId: string; variant: 'full' | 'thumb'; path: string; archivePath: string }> = [];

	for (const item of payload.items) {
		for (const image of item.images) {
			for (const variant of ['full', 'thumb'] as const) {
				const filePath = imageFilePath(config, item.id, image.id, variant);
				if (fs.existsSync(filePath)) {
					photoFiles.push({
						itemId: item.id,
						imageId: image.id,
						variant,
						path: filePath,
						archivePath: variant === 'full' ? image.fullPath : image.thumbPath
					});
				}
			}
		}
	}

	const manifest = {
		app: 'RackTrack',
		version: 1,
		exportedAt,
		itemCount: payload.items.length,
		photoCount: photoFiles.length,
		files: ['racktrack.json', 'items.csv', 'manifest.json', ...photoFiles.map((f) => f.archivePath)]
	};

	const output = new PassThrough();
	const zip = new Zip((error, chunk, final) => {
		if (error) {
			output.destroy(error);
			return;
		}
		if (chunk && chunk.length > 0) output.write(Buffer.from(chunk));
		if (final) output.end();
	});

	const addEntry = (archivePath: string, data: Uint8Array, compress: boolean): void => {
		const entry = compress
			? new ZipDeflate(archivePath, { level: 6 })
			: new ZipPassThrough(archivePath);
		zip.add(entry);
		entry.push(data, true);
	};

	addEntry('racktrack.json', strToU8(JSON.stringify(payload, null, 2)), true);
	addEntry('items.csv', strToU8(csv), true);
	addEntry('manifest.json', strToU8(JSON.stringify(manifest, null, 2)), true);
	for (const file of photoFiles) {
		try {
			// WebP photos are already compressed: store them without recompression.
			addEntry(file.archivePath, new Uint8Array(fs.readFileSync(file.path)), false);
		} catch (error) {
			console.error('[RackTrack] ZIP export: photo missing, skipped', file.archivePath, error);
		}
	}
	zip.end();

	const stamp = exportedAt.slice(0, 16).replace(/[-:T]/g, '');
	return { stream: output, filename: `racktrack-export-${stamp}.zip` };
}

export function exportFilename(format: 'csv' | 'json' | 'zip'): string {
	const stamp = nowIso().slice(0, 16).replace(/[-:T]/g, '');
	return `racktrack-${format === 'csv' ? 'items' : 'export'}-${stamp}.${format}`;
}

export function exportFiltersFromUrl(url: URL): ItemFilters {
	return parseItemFilters(url.searchParams);
}
