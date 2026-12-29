import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';
import sharp from 'sharp';

const ORIGIN = 'http://localhost:5173';
const USERNAME = 'admin';
const PASSWORD = 'Correct-Horse-Battery-42!';
const DATA_DIR = path.resolve('.e2e-data');

function totp(secretBase32: string, username: string, timestamp = Date.now()): string {
	return new TOTP({
		issuer: 'RackTrack',
		label: username,
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: Secret.fromBase32(secretBase32)
	}).generate({ timestamp });
}

async function testImage(width: number, height: number, color: string): Promise<Buffer> {
	return sharp({ create: { width, height, channels: 3, background: color } })
		.jpeg({ quality: 80 })
		.toBuffer();
}

/** Submit a plain (non-enhanced) form and wait for the resulting full-page navigation + hydration. */
async function submitAndWait(page: Page, locator: Locator): Promise<void> {
	await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle' }), locator.click()]);
	await page.waitForLoadState('networkidle');
}

async function fillStable(page: Page, selector: string, value: string): Promise<void> {
	await expect(async () => {
		await page.locator(selector).fill(value);
		await expect(page.locator(selector)).toHaveValue(value);
	}).toPass({ timeout: 10_000 });
}

test('RackTrack end-to-end workflow', async ({ page, request }) => {
	const consoleErrors: string[] = [];
	const pageErrors: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'error') consoleErrors.push(message.text());
	});
	page.on('pageerror', (error) => pageErrors.push(error.message));

	// ---------- 1. First-run setup ----------
	await page.goto('/');
	await expect(page).toHaveURL(/\/setup$/);
	await expect(page.getByRole('heading', { name: 'Enter your setup token' })).toBeVisible();

	const setupToken = fs.readFileSync(path.join(DATA_DIR, 'setup-token'), 'utf8').trim();
	// In dev, Vite may reload once after dependency pre-bundling; wait for a stable hydrated input.
	await page.waitForLoadState('networkidle');
	await expect(async () => {
		await page.getByLabel('Setup token').fill(setupToken.toLowerCase());
		await expect(page.getByLabel('Setup token')).toHaveValue(setupToken.toLowerCase());
		await expect(page.getByRole('button', { name: /Continue/ })).toBeEnabled();
	}).toPass({ timeout: 20_000 });
	await page.getByRole('button', { name: /Continue/ }).click();

	await expect(page.getByRole('heading', { name: 'Create your admin login' })).toBeVisible();
	await page.getByLabel('Username').fill(USERNAME);
	await page.getByLabel('Password (min. 12 characters)').fill(PASSWORD);
	await page.getByLabel('Confirm password').fill(PASSWORD);
	await page.getByRole('button', { name: /Continue/ }).click();

	await expect(page.getByRole('heading', { name: 'Add RackTrack to your authenticator' })).toBeVisible();
	await expect(page.locator('img[alt="QR code for RackTrack TOTP setup"]')).toBeVisible();
	const secret = (await page.locator('code.mono').first().textContent())!.trim();
	expect(secret.length).toBeGreaterThanOrEqual(32);
	await page.getByLabel('6-digit code').fill(totp(secret, USERNAME));
	await page.getByRole('button', { name: /Verify & finish/ }).click();

	await expect(page.getByRole('heading', { name: 'Your recovery codes' })).toBeVisible();
	const recoveryCodes = await page.locator('ul.mono li').allTextContents();
	expect(recoveryCodes).toHaveLength(10);
	expect(recoveryCodes[0]).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
	await page.getByRole('checkbox').check();
	await page.getByRole('button', { name: /Open RackTrack/ }).click();

	await expect(page).toHaveURL(`${ORIGIN}/`);
	await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
	await expect(page.getByText('Your inventory is empty')).toBeVisible();

	// Setup token file is gone and /setup is no longer reachable.
	expect(fs.existsSync(path.join(DATA_DIR, 'setup-token'))).toBe(false);
	await page.goto('/setup');
	await expect(page).toHaveURL(`${ORIGIN}/`);

	// ---------- 2. Theme toggle with cookie persistence ----------
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await page.getByRole('button', { name: 'Switch to light theme' }).click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await page.getByRole('button', { name: 'Switch to dark theme' }).click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

	// ---------- 3. Locations tree ----------
	await page.goto('/locations');
	await page.waitForLoadState('networkidle');
	await expect(page.getByRole('heading', { name: 'Locations', exact: true })).toBeVisible();

	const createLocation = async (name: string, parentLabel?: string) => {
		await fillStable(page, '#new-location-name', name);
		await page.locator('#new-location-parent').selectOption(parentLabel ? { label: parentLabel } : { index: 0 });
		await submitAndWait(page, page.locator('form[action="?/create"] button[type="submit"]'));
		await expect(page.locator('.alert-success')).toContainText('Location created.');
	};
	await createLocation('Home');
	await createLocation('Rack 1', 'Home');
	await createLocation('Shelf B', 'Home');
	await createLocation('Office');
	await expect(page.locator('main')).toContainText('4 locations');

	// Rename Shelf B → Shelf A.
	const shelfRow = page.locator('li[data-location-name="Shelf B"]');
	await shelfRow.locator('summary').click();
	const renameForm = shelfRow.locator('form[action="?/update"]');
	await renameForm.locator('input[name="name"]').fill('Shelf A');
	await submitAndWait(page, renameForm.locator('button[type="submit"]'));
	await expect(page.locator('.alert-success')).toContainText('Location updated.');
	await expect(page.locator('main')).toContainText('Shelf A');

	// Delete guard is enforced server-side (Home still has sub-locations).
	page.once('dialog', (dialog) => dialog.accept());
	const homeRow = page.locator('li[data-location-name="Home"]').first();
	await homeRow.locator('summary').click();
	await submitAndWait(page, homeRow.locator('form[action="?/delete"] button[type="submit"]'));
	await expect(page.locator('.alert-error')).toContainText('sub-location');

	// ---------- 4. Create item with photo ----------
	await page.goto('/items/new');
	await page.waitForLoadState('networkidle');
	await fillStable(page, '#item-name', 'Dell PowerEdge R720');
	await page.locator('#item-category').selectOption({ label: 'Server' });
	await page.locator('#item-status').selectOption('in_use');
	await page.locator('#item-quantity').fill('3');
	await page.locator('#item-usage').selectOption({ label: 'Home / Rack 1' });
	await page.locator('#item-storage').selectOption({ label: 'Home / Shelf A' });
	await page.locator('#item-manufacturer').fill('Dell');
	await page.locator('#item-model').fill('PowerEdge R720');
	await page.locator('#item-serial').fill('ABC123');
	await page.locator('#item-barcode').fill('0123456789012');
	await page.locator('#item-notes').fill('Proxmox host. 100% Production.');
	await page.locator('input[name="photos"]').setInputFiles({
		name: 'server-front.jpg',
		mimeType: 'image/jpeg',
		buffer: await testImage(320, 240, '#0f766e')
	});
	await submitAndWait(page, page.getByRole('button', { name: 'Add item' }));

	await expect(page).toHaveURL(/\/items\/[0-9A-HJKMNP-TV-Z]{12}\?created=1$/);
	const serverId = /\/items\/([0-9A-HJKMNP-TV-Z]{12})/.exec(page.url())![1];
	await expect(page.locator('.alert-success')).toContainText('Item created.');
	await expect(page.getByRole('heading', { name: 'Dell PowerEdge R720' })).toBeVisible();
	await expect(page.getByText('Home / Rack 1').first()).toBeVisible();
	await expect(page.getByText('Home / Shelf A').first()).toBeVisible();
	await expect(page.locator('dt:has-text("Quantity") + dd')).toHaveText('3');
	await expect(page.locator('figure img')).toHaveCount(1);
	await expect(page.locator('figure img')).toHaveAttribute('src', /\/api\/images\/.+\?variant=thumb/);
	await expect
		.poll(async () => page.locator('figure img').evaluate((img: HTMLImageElement) => img.naturalWidth))
		.toBeGreaterThan(0);

	// Second photo, set as cover.
	await page.locator('#upload-photos').setInputFiles({
		name: 'server-back.jpg',
		mimeType: 'image/jpeg',
		buffer: await testImage(200, 200, '#b45309')
	});
	await submitAndWait(page, page.getByRole('button', { name: 'Upload selected' }));
	await expect(page.locator('.alert-success')).toContainText('Photo uploaded.');
	await expect(page.locator('figure')).toHaveCount(2);
	await expect(page.locator('figure').first().locator('.badge')).toContainText('Cover');
	await submitAndWait(page, page.getByRole('button', { name: 'Set cover' }));
	// The cover is rendered first, so the newly selected cover moves to the first position.
	await expect(page.locator('figure').first().locator('.badge')).toContainText('Cover');
	await expect(page.locator('figure').nth(1).locator('.badge')).toHaveCount(0);
	await expect(page.locator('figure').nth(1).getByRole('button', { name: 'Set cover' })).toBeVisible();

	// ---------- 5. Component hierarchy ----------
	await page.getByRole('link', { name: 'Add component' }).click();
	await expect(page).toHaveURL(/\/items\/new\?parent=/);
	await page.waitForLoadState('networkidle');
	await expect(page.locator('#item-parent')).toHaveValue(serverId);
	await fillStable(page, '#item-name', 'RAM 32GB DDR4');
	await page.locator('#item-category').selectOption({ label: 'PC Components' });
	await page.locator('#item-status').selectOption('in_use');
	await submitAndWait(page, page.getByRole('button', { name: 'Add item' }));
	await expect(page).toHaveURL(/\/items\/[0-9A-HJKMNP-TV-Z]{12}\?created=1$/);
	await expect(page.getByRole('link', { name: 'Dell PowerEdge R720' }).last()).toBeVisible();
	await page.getByRole('link', { name: 'Dell PowerEdge R720' }).last().click();
	await expect(page.getByRole('heading', { name: 'Dell PowerEdge R720' })).toBeVisible();
	await expect(page.locator('main')).toContainText('RAM 32GB DDR4');

	// Cycle prevention in the edit form: self and children are not offered as parent.
	await page.goto(`/items/${serverId}/edit`);
	await page.waitForLoadState('networkidle');
	await expect(page.locator('#item-parent option', { hasText: 'Dell PowerEdge R720' })).toHaveCount(0);
	await expect(page.locator('#item-parent option', { hasText: 'RAM 32GB DDR4' })).toHaveCount(0);
	await expect(page.locator('#item-quantity')).toHaveValue('3');
	await fillStable(page, '#item-name', 'Dell PowerEdge R720');
	await page.locator('#item-quantity').fill('2');
	await submitAndWait(page, page.getByRole('button', { name: 'Save changes' }));
	await expect(page.locator('.alert-success')).toContainText('Changes saved.');
	await expect(page.locator('dt:has-text("Quantity") + dd')).toHaveText('2');

	// ---------- 6. Inventory list: search, filters, export ----------
	await page.goto('/items');
	await page.waitForLoadState('networkidle');
	await expect(page.locator('main')).toContainText('2 items in total');
	await expect(page.locator('main').getByText('Qty', { exact: true })).toBeVisible();
	await expect(page.locator('tbody tr').filter({ hasText: 'Dell PowerEdge R720' })).toContainText('2');
	await fillStable(page, '#filter-q', 'poweredge');
	await Promise.all([
		page.waitForNavigation({ waitUntil: 'networkidle' }),
		page.getByRole('button', { name: 'Search' }).click()
	]);
	await page.waitForLoadState('networkidle');
	await expect(page).toHaveURL(/q=poweredge/);
	// Searching the parent name also finds components installed in it.
	await expect(page.locator('main')).toContainText('2 items match your filters');
	await expect(page.locator('main')).toContainText('RAM 32GB DDR4');

	// Serial number search uniquely finds the server.
	await page.goto('/items?q=ABC123');
	await page.waitForLoadState('networkidle');
	await expect(page.locator('main')).toContainText('1 item match your filters');
	await expect(page.locator('main')).toContainText('Dell PowerEdge R720');
	await expect(page.locator('main')).not.toContainText('RAM 32GB DDR4');

	// Location filter (auto-submits on change) restricted to Home / Rack 1.
	await page.goto('/items');
	await page.waitForLoadState('networkidle');
	await Promise.all([
		page.waitForNavigation({ waitUntil: 'networkidle' }),
		page.locator('#filter-usage').selectOption({ label: 'Home / Rack 1' })
	]);
	await page.waitForLoadState('networkidle');
	await expect(page).toHaveURL(/usage=/);
	await expect(page.locator('main')).toContainText('Dell PowerEdge R720');

	// No-match search shows empty state, then clear.
	await page.goto('/items?q=doesnotexist');
	await page.waitForLoadState('networkidle');
	await expect(page.getByRole('heading', { name: 'No items match these filters' })).toBeVisible();
	await page.getByRole('link', { name: 'Clear filters' }).first().click();
	await expect(page).toHaveURL(`${ORIGIN}/items`);
	await page.waitForLoadState('networkidle');

	// CSV download (filtered view).
	await page.goto('/items?q=ABC123');
	await page.waitForLoadState('networkidle');
	const [csvDownload] = await Promise.all([
		page.waitForEvent('download'),
		page.getByRole('link', { name: 'Export CSV' }).click()
	]);
	expect(csvDownload.suggestedFilename()).toMatch(/^racktrack-items-\d+\.csv$/);
	const csvPath = await csvDownload.path();
	const csvContent = fs.readFileSync(csvPath!, 'utf8');
	expect(csvContent.startsWith('\uFEFFID;Name;Category;Status;Quantity;')).toBe(true);
	expect(csvContent).toContain('Dell PowerEdge R720');
	expect(csvContent).toContain(';Server;in_use;2;');
	expect(csvContent).not.toContain('RAM 32GB DDR4');

	// ---------- 7. QR labels ----------
	await page.goto('/items');
	await page.waitForLoadState('networkidle');
	await page.getByRole('checkbox', { name: 'Select Dell PowerEdge R720 for label printing' }).check();
	await Promise.all([
		page.waitForNavigation({ waitUntil: 'networkidle' }),
		page.getByRole('button', { name: 'Print labels for selected' }).click()
	]);
	await page.waitForLoadState('networkidle');
	await expect(page).toHaveURL(/\/labels\/print\?ids=/);
	await expect(page.getByRole('heading', { name: 'Print QR labels' })).toBeVisible();
	await expect(page.locator('.label-cell').filter({ hasText: 'Dell PowerEdge R720' })).toHaveCount(1);
	await expect(page.locator('.label-qr')).toHaveCount(1);
	await expect(page.locator('.label-qr')).toHaveAttribute('src', /^data:image\/png;base64,/);

	// Selecting an offset skips cells at the start of the sheet.
	await Promise.all([
		page.waitForNavigation({ waitUntil: 'networkidle' }),
		page.locator('#label-offset').selectOption('23')
	]);
	await page.waitForLoadState('networkidle');
	await expect(page).toHaveURL(/offset=23/);
	await expect(page.locator('.label-sheet')).toHaveCount(1);
	await expect(page.locator('.label-cell-empty')).toHaveCount(23);
	await expect(page.locator('.label-cell').last()).toContainText('Dell PowerEdge R720');

	// ---------- 8. Scanner: manual lookup, unknown code, photo fallback ----------
	await page.goto('/scan');
	await page.waitForLoadState('networkidle');
	await expect(page.getByRole('heading', { name: 'Scan code' })).toBeVisible();
	await fillStable(page, '#scanner-manual', '0123456789012');
	await page.getByRole('button', { name: 'Look up' }).click();
	await expect(page).toHaveURL(`${ORIGIN}/items/${serverId}`);

	await page.goto('/scan');
	await page.waitForLoadState('networkidle');
	await fillStable(page, '#scanner-manual', 'UNKNOWN-CODE-777');
	await page.getByRole('button', { name: 'Look up' }).click();
	await expect(page.getByRole('heading', { name: 'No matching item' })).toBeVisible();
	await expect(page.locator('.mono').filter({ hasText: 'UNKNOWN-CODE-777' })).toBeVisible();
	await page.getByRole('link', { name: 'Create item with this barcode' }).click();
	await expect(page).toHaveURL(/\/items\/new\?barcode=UNKNOWN-CODE-777/);
	await page.waitForLoadState('networkidle');
	await expect(page.locator('#item-barcode')).toHaveValue('UNKNOWN-CODE-777');

	// Photo fallback: upload a generated QR code for the item's label URL.
	await page.goto('/scan');
	await page.waitForLoadState('networkidle');
	const qrPng = await QRCode.toBuffer(`${ORIGIN}/i/${serverId}`, { width: 360, margin: 2 });
	await page
		.locator('input[type="file"][aria-label="Choose a photo containing a barcode or QR code"]')
		.setInputFiles({ name: 'label-qr.png', mimeType: 'image/png', buffer: qrPng });
	await expect(page).toHaveURL(`${ORIGIN}/items/${serverId}`, { timeout: 25_000 });
	await expect(page.getByRole('heading', { name: 'Dell PowerEdge R720' })).toBeVisible();

	// ---------- 9. Settings: category, recovery codes, MCP API keys ----------
	await page.goto('/settings');
	await page.waitForLoadState('networkidle');
	await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
	// AI assistant defaults to disabled and cannot be toggled without server config.
	await expect(page.getByRole('heading', { name: 'AI assistant' })).toBeVisible();
	await expect(page.getByRole('switch', { name: 'Enable AI assistant' })).toBeDisabled();
	await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'AI Chat' })).toHaveCount(0);
	await fillStable(page, '#new-category', 'Lab Gear');
	await submitAndWait(page, page.locator('form[action="?/createCategory"] button[type="submit"]'));
	await expect(page.locator('.alert-success')).toContainText('Category created.');
	await expect(page.locator('main')).toContainText('Lab Gear');

	const regenerateForm = page.locator('form[action="?/regenerateRecovery"]');
	await regenerateForm.locator('input[name="currentPassword"]').fill(PASSWORD);
	await regenerateForm.locator('input[name="totpCode"]').fill(totp(secret, USERNAME));
	await submitAndWait(page, regenerateForm.getByRole('button', { name: 'Regenerate codes' }));
	await expect(page.getByRole('heading', { name: 'New recovery codes' })).toBeVisible();
	const recoveryPanel = page.locator('section.card').filter({ hasText: 'New recovery codes' });
	await expect(recoveryPanel.locator('ul li')).toHaveCount(10);

	// MCP API key: generate, use against /mcp, hide after reload, revoke.
	await fillStable(page, '#api-key-name', 'Playwright Client');
	await submitAndWait(page, page.locator('form[action="?/createApiKey"] button[type="submit"]'));
	await expect(page.locator('.alert-success')).toContainText('API key created');
	await expect(page.getByRole('heading', { name: 'New API key: Playwright Client' })).toBeVisible();
	const keyPanel = page.locator('section.card').filter({ hasText: 'New API key: Playwright Client' });
	const keyToken = (await keyPanel.locator('code').filter({ hasText: /^rtk_/ }).first().textContent())!.trim();
	expect(keyToken).toMatch(/^rtk_[A-Za-z0-9_-]{43}$/);

	const mcpCall = async (body: unknown) => {
		const response = await request.post('/mcp', {
			headers: {
				Authorization: `Bearer ${keyToken}`,
				'Content-Type': 'application/json',
				Accept: 'application/json, text/event-stream'
			},
			data: body
		});
		return { status: response.status(), text: await response.text() };
	};
	const parseMcp = (text: string) => {
		if (text.includes('data:')) {
			const lines = text
				.split(/\r?\n/)
				.filter((line) => line.startsWith('data:'))
				.map((line) => line.slice(5).trim())
				.filter(Boolean);
			return JSON.parse(lines[lines.length - 1]);
		}
		return JSON.parse(text);
	};
	const toolsResponse = await mcpCall({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
	expect(toolsResponse.status).toBe(200);
	const parsedTools = parseMcp(toolsResponse.text);
	const toolNames = parsedTools.result.tools.map((tool: { name: string }) => tool.name);
	expect(toolNames).toEqual(
		expect.arrayContaining([
			'search_items',
			'get_item',
			'create_item',
			'update_item',
			'delete_item',
			'create_location'
		])
	);

	// Missing key is rejected.
	const noAuth = await request.post('/mcp', {
		headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
		data: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
	});
	expect(noAuth.status()).toBe(401);

	// Full key is never shown again; active key remains listed with prefix.
	await page.reload();
	await page.waitForLoadState('networkidle');
	const settingsText = (await page.locator('main').textContent()) ?? '';
	expect(settingsText).toContain('Playwright Client');
	expect(settingsText).toContain(keyToken.slice(0, 12));
	expect(settingsText).not.toContain(keyToken);

	// Revoke → key disappears and MCP requests fail immediately.
	page.once('dialog', (dialog) => dialog.accept());
	await submitAndWait(page, page.locator('form[action="?/revokeApiKey"] button[type="submit"]').first());
	await expect(page.locator('.alert-success')).toContainText('API key revoked');
	await expect(page.locator('main')).not.toContainText('Playwright Client');
	const afterRevoke = await mcpCall({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
	expect(afterRevoke.status).toBe(401);

	// Export links exist.
	await expect(page.locator('a[href="/api/export?format=zip"]')).toBeVisible();
	await expect(page.locator('a[href="/api/export?format=json"]')).toBeVisible();

	// ---------- 10. Logout & login (password + TOTP) ----------
	await submitAndWait(page, page.locator('button[title="Sign out"]'));
	await expect(page).toHaveURL(`${ORIGIN}/login`);
	await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

	// Protected page redirects to login with next target.
	await page.goto('/items');
	await expect(page).toHaveURL(/\/login\?next=%2Fitems/);
	await page.waitForLoadState('networkidle');
	await page.getByLabel('Username').fill(USERNAME);
	await page.getByLabel('Password').fill(PASSWORD);
	await page.getByRole('button', { name: /Continue/ }).click();
	await expect(page).toHaveURL(/\/login\/otp\?next=%2Fitems/);
	await page.waitForLoadState('networkidle');

	// Wrong code is rejected.
	await page.getByLabel('Authenticator code').fill('000000');
	await page.getByRole('button', { name: /Verify & sign in/ }).click();
	await expect(page.locator('.alert-error')).toContainText('Invalid authentication code.');

	// Use the next TOTP time step (the previous step was consumed by the step-up check in Settings).
	// Near a 30s boundary, wait briefly so "+30s" stays within the server's +/-1 step window.
	const remainingMs = 30_000 - (Date.now() % 30_000);
	if (remainingMs < 6_000) await page.waitForTimeout(remainingMs + 250);
	await page.getByLabel('Authenticator code').fill(totp(secret, USERNAME, Date.now() + 30_000));
	await page.getByRole('button', { name: /Verify & sign in/ }).click();
	await expect(page).toHaveURL(`${ORIGIN}/items`);
	await expect(page.locator('main')).toContainText('Dell PowerEdge R720');

	// ---------- 11. Mobile navigation & PWA assets ----------
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/');
	await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeHidden();
	await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Inventory' }).click();
	await expect(page).toHaveURL(`${ORIGIN}/items`);
	await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible();
	await expect(page.locator('main')).toContainText('Qty 2');
	await expect(page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'AI Chat' })).toHaveCount(0);

	// Direct visit to /chat explains how to configure the assistant when disabled.
	await page.goto('/chat');
	await expect(page.getByRole('heading', { name: 'AI Chat' })).toBeVisible();
	await expect(page.locator('main')).toContainText('AI provider is not configured');

	const manifestResponse = await request.get('/manifest.webmanifest');
	expect(manifestResponse.ok()).toBe(true);
	const manifest = (await manifestResponse.json()) as { name: string; display: string; icons: unknown[] };
	expect(manifest.name).toBe('RackTrack');
	expect(manifest.display).toBe('standalone');
	expect(manifest.icons.length).toBeGreaterThanOrEqual(3);
	const offlineResponse = await request.get('/offline');
	expect(offlineResponse.ok()).toBe(true);
	expect(await offlineResponse.text()).toContain("You're offline");

	// Two 400 responses are intentional in this flow: deleting Home (has children) and a wrong TOTP code.
	// Chromium logs those as generic resource errors; everything else is unexpected.
	const unexpectedConsoleErrors = consoleErrors.filter(
		(message) => !message.includes('Failed to load resource: the server responded with a status of 400')
	);
	expect(pageErrors, `page errors: ${pageErrors.join('\n')}`).toEqual([]);
	expect(unexpectedConsoleErrors, `console errors: ${unexpectedConsoleErrors.join('\n')}`).toEqual([]);
});
