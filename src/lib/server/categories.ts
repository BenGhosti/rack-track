import { newEntityId, newUuid } from './crypto';
import { getDb, nowIso, type Db } from './db';
import { UserError } from './errors';
import { normalizeSearchText } from '../scan-utils';

export interface Category {
	id: string;
	name: string;
	itemCount: number;
}

export function listCategories(db: Db = getDb()): Category[] {
	const rows = db
		.prepare(
			`SELECT c.id, c.name, COUNT(i.id) AS item_count
			 FROM categories c
			 LEFT JOIN items i ON i.category_id = c.id
			 GROUP BY c.id
			 ORDER BY c.name COLLATE NOCASE ASC`
		)
		.all() as Array<{ id: string; name: string; item_count: number }>;
	return rows.map((row) => ({ id: row.id, name: row.name, itemCount: row.item_count }));
}

export function categoryExists(db: Db, id: string): boolean {
	return Boolean(db.prepare('SELECT 1 AS ok FROM categories WHERE id = ?').get(id));
}

export function createCategory(db: Db, name: string): Category {
	const norm = normalizeSearchText(name);
	if (!norm) throw new UserError('Name is required.');
	if (db.prepare('SELECT 1 AS ok FROM categories WHERE name_norm = ?').get(norm)) {
		throw new UserError('A category with this name already exists.');
	}
	const id = newEntityId('cat');
	try {
		db.prepare('INSERT INTO categories (id, name, name_norm, created_at) VALUES (?, ?, ?, ?)').run(
			id,
			name,
			norm,
			nowIso()
		);
	} catch {
		throw new UserError('A category with this name already exists.');
	}
	return { id, name, itemCount: 0 };
}

export function renameCategory(db: Db, id: string, name: string): void {
	const existing = db.prepare('SELECT id FROM categories WHERE id = ?').get(id);
	if (!existing) throw new UserError('Category not found.');
	const norm = normalizeSearchText(name);
	const duplicate = db
		.prepare('SELECT id FROM categories WHERE name_norm = ? AND id <> ?')
		.get(norm, id);
	if (duplicate) throw new UserError('A category with this name already exists.');
	db.prepare('UPDATE categories SET name = ?, name_norm = ? WHERE id = ?').run(name, norm, id);
}

export function deleteCategory(db: Db, id: string): void {
	const row = db
		.prepare(
			`SELECT c.id, COUNT(i.id) AS item_count
			 FROM categories c LEFT JOIN items i ON i.category_id = c.id
			 WHERE c.id = ? GROUP BY c.id`
		)
		.get(id) as { id: string; item_count: number } | undefined;
	if (!row) throw new UserError('Category not found.');
	if (row.item_count > 0) {
		throw new UserError(
			`Cannot delete this category: ${row.item_count} item${row.item_count === 1 ? '' : 's'} still use it.`
		);
	}
	db.prepare('DELETE FROM categories WHERE id = ?').run(id);
}

/** Used only by tests to create an id when needed. */
export function newCategoryId(): string {
	return newUuid();
}
