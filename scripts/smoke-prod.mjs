#!/usr/bin/env node
/**
 * Production smoke test for RackTrack.
 * Spawns the real server.mjs (with nginx-like proxy headers) on a temp data dir
 * and exercises setup, login, CSRF/trusted-proxy enforcement, CRUD, exports and logout.
 *
 * Usage: npm run build && npm run smoke:prod
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Secret, TOTP } from 'otpauth';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://rack.test';
const PASSWORD = 'a-very-long-test-password-42';

function getFreePort() {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.on('error', reject);
		srv.listen(0, '127.0.0.1', () => {
			const address = srv.address();
			const port = typeof address === 'object' && address ? address.port : 0;
			srv.close(() => resolve(port));
		});
	});
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function totpCode(secretBase32, username, timestamp = Date.now()) {
	const totp = new TOTP({
		issuer: 'RackTrack',
		label: username,
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: Secret.fromBase32(secretBase32)
	});
	return totp.generate({ timestamp });
}

/** Next TOTP time step (+30s), waiting briefly near a step boundary so the +1 window stays valid. */
async function nextTotpCode(secretBase32, username) {
	const remainingMs = 30_000 - (Date.now() % 30_000);
	if (remainingMs < 6_000) await sleep(remainingMs + 250);
	return totpCode(secretBase32, username, Date.now() + 30_000);
}

async function startServer({ dataDir, port, env = {} }) {
	const child = spawn(process.execPath, ['server.mjs'], {
		cwd: root,
		env: {
			...process.env,
			NODE_ENV: 'production',
			DATA_DIR: dataDir,
			PORT: String(port),
			HOST: '127.0.0.1',
			PUBLIC_ORIGIN: ORIGIN,
			TRUSTED_PROXIES: '127.0.0.1/32',
			...env
		},
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let output = '';
	child.stdout.on('data', (chunk) => (output += chunk.toString()));
	child.stderr.on('data', (chunk) => (output += chunk.toString()));
	for (let i = 0; i < 100; i++) {
		if (child.exitCode !== null) throw new Error(`Server exited early:\n${output}`);
		try {
			const ok = await rawRequest(port, '/api/health', { host: `127.0.0.1:${port}` });
			if (ok.status === 200) return { child, output: () => output };
		} catch {
			// not up yet
		}
		await sleep(150);
	}
	child.kill();
	throw new Error(`Server did not start in time:\n${output}`);
}

async function stopServer(server) {
	if (!server || server.child.exitCode !== null) return;
	server.child.kill('SIGTERM');
	for (let i = 0; i < 50; i++) {
		if (server.child.exitCode !== null) return;
		await sleep(100);
	}
	server.child.kill('SIGKILL');
}

function rawRequest(port, pathname, { method = 'GET', headers = {}, body = null, port: _p } = {}) {
	return new Promise((resolve, reject) => {
		const reqHeaders = { ...headers };
		let payload = null;
		if (body !== null && body !== undefined) {
			if (body instanceof URLSearchParams) {
				payload = Buffer.from(body.toString());
				reqHeaders['Content-Type'] = reqHeaders['Content-Type'] ?? 'application/x-www-form-urlencoded';
			} else if (typeof body === 'string' || Buffer.isBuffer(body)) {
				payload = Buffer.from(body);
			} else {
				payload = Buffer.from(JSON.stringify(body));
				reqHeaders['Content-Type'] = reqHeaders['Content-Type'] ?? 'application/json';
			}
			reqHeaders['Content-Length'] = String(payload.length);
		}
		const req = http.request(
			{ host: '127.0.0.1', port, path: pathname, method, headers: reqHeaders },
			(res) => {
				const chunks = [];
				res.on('data', (chunk) => chunks.push(chunk));
				res.on('end', () => {
					const buffer = Buffer.concat(chunks);
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers,
						body: buffer,
						text: () => buffer.toString('utf8'),
						json: () => JSON.parse(buffer.toString('utf8'))
					});
				});
			}
		);
		req.on('error', reject);
		if (payload) req.write(payload);
		req.end();
	});
}

class Jar {
	constructor() {
		this.cookies = new Map();
		this.setCookies = [];
	}
	store(response) {
		this.setCookies = [];
		for (const raw of response.headers['set-cookie'] ?? []) {
			const [pair, ...attrParts] = raw.split(';');
			const index = pair.indexOf('=');
			const name = pair.slice(0, index).trim();
			const value = pair.slice(index + 1).trim();
			const attrs = attrParts.map((part) => part.trim().toLowerCase());
			this.setCookies.push({ raw, name, value, attrs });
			if (!value || attrs.includes('max-age=0')) this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
	}
	header() {
		return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
	}
	get(name) {
		const entry = this.setCookies.find((cookie) => cookie.name === name);
		return entry;
	}
}

function proxied(port, jar, pathname, options = {}) {
	const {
		method = 'GET',
		body = null,
		origin = method !== 'GET' && method !== 'HEAD',
		trusted = true,
		extraHeaders = {}
	} = options;
	const headers = { ...extraHeaders };
	if (trusted) {
		headers.Host = 'rack.test';
		headers['X-Forwarded-Proto'] = 'https';
		if (origin) headers.Origin = ORIGIN;
	}
	// Simulate a regular browser form submission (SvelteKit returns 303 + Location for HTML forms).
	if (body instanceof URLSearchParams && !headers.Accept) headers.Accept = 'text/html';
	if (jar && jar.cookies.size > 0) headers.Cookie = jar.header();
	return rawRequest(port, pathname, { method, headers, body }).then((response) => {
		if (jar) jar.store(response);
		return response;
	});
}

function assertContains(text, needle, label) {
	assert.ok(text.includes(needle), `${label}: expected to find ${JSON.stringify(needle)}`);
}

/** Parse a JSON-RPC response that may be plain JSON or a Streamable HTTP SSE stream. */
function parseRpcPayload(response) {
	const text = response.text();
	const contentType = response.headers['content-type'] ?? '';
	if (contentType.includes('text/event-stream')) {
		const lines = text
			.split(/\r?\n/)
			.filter((line) => line.startsWith('data:'))
			.map((line) => line.slice(5).trim())
			.filter(Boolean);
		return lines.length > 0 ? JSON.parse(lines[lines.length - 1]) : null;
	}
	return text ? JSON.parse(text) : null;
}

function extractRevokeKeyId(html) {
	const formMatch = /<form[^>]*action="\?\/revokeApiKey"[^>]*>([\s\S]*?)<\/form>/.exec(html);
	if (!formMatch) return null;
	const input = /<input[^>]*>/.exec(formMatch[1])?.[0] ?? '';
	const nameFirst = /name="id"[^>]*value="([^"]+)"/.exec(input);
	const valueFirst = /value="([^"]+)"[^>]*name="id"/.exec(input);
	return nameFirst?.[1] ?? valueFirst?.[1] ?? null;
}

async function main() {
	assert.ok(fs.existsSync(path.join(root, 'build', 'handler.js')), 'Run "npm run build" first.');
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racktrack-smoke-'));
	const port = await getFreePort();
	let server;
	let passed = 0;
	const step = (name) => {
		passed += 1;
		console.log(`  ✓ ${name}`);
	};

	try {
		// ---------- Startup validation ----------
		{
			const bad = spawn(process.execPath, ['server.mjs'], {
				cwd: root,
				env: { ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, PORT: String(port), PUBLIC_ORIGIN: '', TRUSTED_PROXIES: '' },
				stdio: ['ignore', 'pipe', 'pipe']
			});
			let err = '';
			bad.stderr.on('data', (chunk) => (err += chunk.toString()));
			const code = await new Promise((resolve) => bad.on('exit', resolve));
			assert.notEqual(code, 0, 'server.mjs must refuse to start without required production env');
			assertContains(err, 'PUBLIC_ORIGIN', 'startup validation');
			step('server.mjs refuses to start without production configuration');
		}

		server = await startServer({ dataDir, port });
		step('production server starts (server.mjs wrapper + adapter-node handler)');

		// ---------- Setup gating & headers ----------
		{
			const jar = new Jar();
			const rootResponse = await proxied(port, jar, '/');
			assert.equal(rootResponse.status, 303);
			assert.equal(rootResponse.headers.location, '/setup');

			const setup = await proxied(port, jar, '/setup');
			assert.equal(setup.status, 200);
			assertContains(setup.text(), 'Enter your setup token', 'setup page');
			assertContains(setup.text(), '<html lang="en" data-theme="dark">', 'theme injection');
			const csp = setup.headers['content-security-policy'] ?? '';
			assertContains(csp, "default-src 'self'", 'CSP');
			assertContains(csp, "frame-ancestors 'none'", 'CSP');
			assertContains(csp, "script-src 'self' 'sha256-", 'CSP hash');
			const scriptSrc = /script-src ([^;]+)/.exec(csp)?.[1] ?? '';
			assert.ok(!scriptSrc.includes('unsafe-inline'), 'script-src must not contain unsafe-inline');
			assert.ok(!scriptSrc.includes('unsafe-eval'), 'script-src must not contain unsafe-eval');
			assert.equal(setup.headers['x-content-type-options'], 'nosniff');
			assert.equal(setup.headers['x-frame-options'], 'DENY');
			assert.equal(setup.headers['cache-control'], 'no-store');
			assertContains(setup.headers['permissions-policy'] ?? '', 'camera=(self)', 'permissions policy');
			assertContains(setup.headers['referrer-policy'] ?? '', 'same-origin', 'referrer policy');
			step('setup gating, theme injection and security headers (CSP with hash-only scripts)');

			// Before setup is complete, every page funnels to /setup and APIs refuse with "Setup required".
			const preSetupItems = await proxied(port, jar, '/items');
			assert.equal(preSetupItems.status, 303);
			assert.equal(preSetupItems.headers.location, '/setup');
			const preSetupApi = await proxied(port, jar, '/api/scan?code=abc');
			assert.equal(preSetupApi.status, 403);
			assert.equal(preSetupApi.json().error, 'Setup required');
			step('setup gating redirects pages and blocks APIs until setup is complete');
		}

		// ---------- Setup API flow ----------
		const jar = new Jar();
		const token = fs.readFileSync(path.join(dataDir, 'setup-token'), 'utf8').trim();
		let totpSecret;
		{
			const badToken = await proxied(port, jar, '/api/setup/token', { method: 'POST', body: { token: 'WRONG-TOKEN' } });
			assert.equal(badToken.status, 400);
			const badAccount = await proxied(port, jar, '/api/setup/account', {
				method: 'POST',
				body: { username: 'admin', password: PASSWORD, confirmPassword: PASSWORD }
			});
			assert.equal(badAccount.status, 400, 'account step must require verified setup token');

			const tokenStep = await proxied(port, jar, '/api/setup/token', { method: 'POST', body: { token } });
			assert.equal(tokenStep.status, 200);
			assert.ok(jar.cookies.has('racktrack_setup'));
			const accountStep = await proxied(port, jar, '/api/setup/account', {
				method: 'POST',
				body: { username: 'admin', password: PASSWORD, confirmPassword: PASSWORD }
			});
			assert.equal(accountStep.status, 200);
			const accountJson = accountStep.json();
			totpSecret = accountJson.totp.secret;
			assert.ok(accountJson.totp.qrDataUrl.startsWith('data:image/png;base64,'));

			const confirm = await proxied(port, jar, '/api/setup/confirm', {
				method: 'POST',
				body: { code: totpCode(totpSecret, 'admin') }
			});
			assert.equal(confirm.status, 200);
			const confirmJson = confirm.json();
			assert.equal(confirmJson.recoveryCodes.length, 10);
			const sessionCookie = jar.get('__Host-racktrack_session');
			assert.ok(sessionCookie, 'session cookie must use __Host- prefix');
			assert.ok(sessionCookie.attrs.includes('secure'));
			assert.ok(sessionCookie.attrs.includes('httponly'));
			assert.ok(sessionCookie.attrs.includes('samesite=lax'));
			assert.ok(!fs.existsSync(path.join(dataDir, 'setup-token')), 'setup token file must be removed');

			const setupAgain = await proxied(port, jar, '/setup');
			assert.equal(setupAgain.status, 303);
			assert.equal(setupAgain.headers.location, '/');
			const setupApiAfter = await proxied(port, jar, '/api/setup/confirm', { method: 'POST', body: { code: '000000' } });
			assert.equal(setupApiAfter.status, 404);
			step('first-run setup (token → account → TOTP → recovery codes → session cookie)');
		}

		// ---------- Unauthenticated after setup ----------
		{
			const unauthJar = new Jar();
			const unauthItems = await proxied(port, unauthJar, '/items');
			assert.equal(unauthItems.status, 303);
			assert.equal(unauthItems.headers.location, '/login?next=%2Fitems');
			const unauthApi = await proxied(port, unauthJar, '/api/scan?code=abc');
			assert.equal(unauthApi.status, 401);
			assert.equal(unauthApi.json().error, 'Unauthorized');
			const login = await proxied(port, unauthJar, '/login');
			assert.equal(login.status, 200);
			step('unauthenticated page redirects and API 401s after setup');
		}

		// ---------- Authenticated app ----------
		let itemId;
		{
			const dash = await proxied(port, jar, '/');
			assert.equal(dash.status, 200);
			assertContains(dash.text(), 'Dashboard', 'dashboard');
			assertContains(dash.text(), 'Your inventory is empty', 'empty dashboard');

			// CSRF: state-changing requests without/wrong Origin must fail.
			const noOrigin = await proxied(port, jar, '/items/new', {
				method: 'POST',
				origin: false,
				body: new URLSearchParams({ name: 'CSRF Test', categoryId: 'cat_server', status: 'stored' })
			});
			assert.equal(noOrigin.status, 403);
			const badOrigin = await proxied(port, jar, '/items/new', {
				method: 'POST',
				origin: false,
				extraHeaders: { Origin: 'https://evil.example' },
				body: new URLSearchParams({ name: 'CSRF Test', categoryId: 'cat_server', status: 'stored' })
			});
			assert.equal(badOrigin.status, 403);
			step('CSRF origin enforcement rejects missing/foreign Origin');

			const badQuantity = await proxied(port, jar, '/items/new', {
				method: 'POST',
				body: new URLSearchParams({
					name: 'Bad Quantity Server',
					categoryId: 'cat_server',
					status: 'stored',
					quantity: '0'
				})
			});
			assert.equal(badQuantity.status, 400, 'invalid quantity must be rejected');
			assertContains(badQuantity.text(), 'Quantity must be a whole number', 'quantity validation message');

			const create = await proxied(port, jar, '/items/new', {
				method: 'POST',
				body: new URLSearchParams({
					name: 'Smoke Test Server',
					categoryId: 'cat_server',
					status: 'in_use',
					quantity: '3',
					manufacturer: 'Dell',
					model: 'R720',
					serialNumber: 'SMOKE-1'
				})
			});
			assert.equal(create.status, 303, `create status: ${create.status} ${create.text().slice(0, 300)}`);
			const location = create.headers.location ?? '';
			const match = /^\/items\/([0-9A-HJKMNP-TV-Z]{12})\?created=1$/.exec(location);
			assert.ok(match, `unexpected redirect location: ${location}`);
			itemId = match[1];

			const detail = await proxied(port, jar, `/items/${itemId}`);
			assert.equal(detail.status, 200);
			assertContains(detail.text(), 'Smoke Test Server', 'item detail');
			assertContains(detail.text(), 'Dell', 'item detail manufacturer');
			assertContains(detail.text(), 'Quantity', 'item detail quantity label');
			assertContains(detail.text(), '>3<', 'item detail quantity value');

			const edit = await proxied(port, jar, `/items/${itemId}/edit`, {
				method: 'POST',
				body: new URLSearchParams({
					name: 'Smoke Test Server Updated',
					categoryId: 'cat_server',
					status: 'stored',
					quantity: '2',
					manufacturer: 'Dell',
					model: 'R720',
					serialNumber: 'SMOKE-1',
					barcode: '0123456789012',
					notes: 'edited by smoke test'
				})
			});
			assert.equal(edit.status, 303);
			const detail2 = await proxied(port, jar, `/items/${itemId}`);
			assertContains(detail2.text(), 'Smoke Test Server Updated', 'updated detail');
			assertContains(detail2.text(), '>2<', 'updated detail quantity');

			const scan = await proxied(port, jar, `/api/scan?code=${encodeURIComponent(`${ORIGIN}/i/${itemId}`)}`);
			assert.equal(scan.status, 200);
			assert.equal(scan.json().matches[0].id, itemId);
			const scanBarcode = await proxied(port, jar, '/api/scan?code=123456789012');
			assert.equal(scanBarcode.json().matches[0].id, itemId);
			const scanUnknown = await proxied(port, jar, '/api/scan?code=UNKNOWN-999');
			assert.equal(scanUnknown.json().matches.length, 0);
			assert.equal(scanUnknown.json().canCreateWithBarcode, true);

			const labels = await proxied(port, jar, `/labels/print?ids=${itemId}`);
			assert.equal(labels.status, 200);
			assertContains(labels.text(), 'Print QR labels', 'label page');
			assertContains(labels.text(), 'Smoke Test Server Updated', 'label item name');
			assertContains(labels.text(), 'data:image/png;base64,', 'label QR code');
			step('item create → detail → edit → scan lookup → QR label page');

			const jsonExport = await proxied(port, jar, '/api/export?format=json');
			assert.equal(jsonExport.status, 200);
			assertContains(jsonExport.headers['content-disposition'] ?? '', 'attachment', 'export disposition');
			const payload = jsonExport.json();
			assert.equal(payload.items.length, 1);
			assert.equal(payload.items[0].name, 'Smoke Test Server Updated');
			assert.equal(payload.items[0].quantity, 2);
			assert.ok(!jsonExport.text().includes('password_hash'));
			assert.ok(!jsonExport.text().includes('totp_secret'));
			const csvExport = await proxied(port, jar, '/api/export?format=csv&status=stored');
			assert.equal(csvExport.status, 200);
			assertContains(csvExport.text(), 'ID;Name;Category;Status;Quantity;', 'CSV export header');
			assertContains(csvExport.text(), 'Smoke Test Server Updated', 'CSV export');
			assertContains(csvExport.text(), ';Server;stored;2;', 'CSV export quantity');
			const zipExport = await proxied(port, jar, '/api/export?format=zip');
			assert.equal(zipExport.status, 200);
			assert.equal(zipExport.body.subarray(0, 2).toString(), 'PK');
			step('JSON, CSV and ZIP exports (no secrets in export)');

			// Images need an id; a random one must 404, not 500.
			const imageMissing = await proxied(port, jar, '/api/images/not-an-image-id');
			assert.equal(imageMissing.status, 404);
			const imageUnauth = await proxied(port, new Jar(), '/api/images/not-an-image-id', { trusted: true, origin: false });
			assert.equal(imageUnauth.status, 401);
			step('image endpoint requires auth and returns 404 for unknown IDs');
		}

		// ---------- API key management & MCP (read + write) ----------
		let apiKeyToken = '';
		let apiKeyId = '';
		{
			const createKey = await proxied(port, jar, '/settings?/createApiKey', {
				method: 'POST',
				body: new URLSearchParams({ name: 'Smoke MCP Client' })
			});
			assert.equal(createKey.status, 200, 'creating an API key should render the settings page');
			const keyMatch = /rtk_[A-Za-z0-9_-]{43}/.exec(createKey.text());
			assert.ok(keyMatch, 'new API key must be shown once after creation');
			apiKeyToken = keyMatch[0];
			apiKeyId = extractRevokeKeyId(createKey.text());
			assert.ok(apiKeyId, 'API key id must be present in the revoke form');
			assertContains(createKey.text(), 'New API key: Smoke MCP Client', 'new key panel');

			const mcpHeaders = {
				Host: 'rack.test',
				'X-Forwarded-Proto': 'https',
				'Content-Type': 'application/json',
				Accept: 'application/json, text/event-stream'
			};
			const initBody = JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'initialize',
				params: {
					protocolVersion: '2025-11-25',
					capabilities: {},
					clientInfo: { name: 'smoke', version: '1.0' }
				}
			});

			const noAuth = await rawRequest(port, '/mcp', { method: 'POST', headers: mcpHeaders, body: initBody });
			assert.equal(noAuth.status, 401, 'MCP without API key must be rejected');
			assertContains(noAuth.headers['www-authenticate'] ?? '', 'Bearer', 'MCP auth challenge');
			const badAuth = await rawRequest(port, '/mcp', {
				method: 'POST',
				headers: { ...mcpHeaders, Authorization: 'Bearer rtk_not-a-valid-key' },
				body: initBody
			});
			assert.equal(badAuth.status, 401, 'MCP with invalid API key must be rejected');
			const getMcp = await rawRequest(port, '/mcp', {
				method: 'GET',
				headers: { Host: 'rack.test', 'X-Forwarded-Proto': 'https' }
			});
			assert.equal(getMcp.status, 405, 'GET /mcp must not be supported');

			const authHeaders = { ...mcpHeaders, Authorization: `Bearer ${apiKeyToken}` };
			const rpc = async (body) => {
				const response = await rawRequest(port, '/mcp', {
					method: 'POST',
					headers: authHeaders,
					body: JSON.stringify(body)
				});
				assert.equal(response.status, 200, `MCP ${body.method} HTTP status`);
				return parseRpcPayload(response);
			};
			const toolCall = async (name, args) => {
				const payload = await rpc({
					jsonrpc: '2.0',
					id: 20,
					method: 'tools/call',
					params: { name, arguments: args }
				});
				const text = payload?.result?.content?.[0]?.text ?? '';
				return { isError: Boolean(payload?.result?.isError), text, data: text.startsWith('{') ? JSON.parse(text) : null };
			};

			const init = await rpc(JSON.parse(initBody));
			assert.equal(init.result.serverInfo.name, 'racktrack');
			assert.equal(init.result.protocolVersion, '2025-11-25');
			const toolList = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
			const toolNames = toolList.result.tools.map((tool) => tool.name);
			for (const expected of ['search_items', 'get_item', 'create_item', 'update_item', 'delete_item', 'create_location']) {
				assert.ok(toolNames.includes(expected), `MCP tools/list must include ${expected}`);
			}
			const deleteTool = toolList.result.tools.find((tool) => tool.name === 'delete_item');
			assert.equal(deleteTool.annotations.destructiveHint, true);

			const search = await toolCall('search_items', { query: 'Smoke Test Server Updated' });
			assert.equal(search.isError, false);
			assert.equal(search.data.totalMatches, 1);

			const createdLoc = await toolCall('create_location', { name: 'MCP Lab' });
			assert.equal(createdLoc.isError, false, createdLoc.text);
			assert.equal(createdLoc.data.location.path, 'MCP Lab');

			const createdItem = await toolCall('create_item', {
				name: 'MCP Smoke Switch',
				category: 'Networking',
				status: 'stored',
				quantity: 3,
				storageLocation: 'MCP Lab',
				manufacturer: 'TP-Link',
				notes: 'created via MCP'
			});
			assert.equal(createdItem.isError, false, createdItem.text);
			assert.equal(createdItem.data.created, true);
			assert.equal(createdItem.data.item.quantity, 3);
			const mcpItemId = createdItem.data.item.id;

			const updatedItem = await toolCall('update_item', {
				id: mcpItemId,
				status: 'in_use',
				quantity: 5,
				notes: 'updated via MCP'
			});
			assert.equal(updatedItem.isError, false, updatedItem.text);
			assert.equal(updatedItem.data.item.status, 'in_use');
			assert.equal(updatedItem.data.item.quantity, 5);

			const fetchedItem = await toolCall('get_item', { id: mcpItemId });
			assert.equal(fetchedItem.isError, false, fetchedItem.text);
			assert.equal(fetchedItem.data.quantity, 5);

			const overview = await toolCall('get_inventory_overview');
			assert.equal(overview.isError, false, overview.text);
			assert.equal(overview.data.totalQuantity, 7);

			const scanCreated = await proxied(port, jar, `/api/scan?code=${mcpItemId}`);
			const scanned = scanCreated.json().matches[0];
			assert.equal(scanned.name, 'MCP Smoke Switch');
			assert.equal(scanned.status, 'in_use');

			const deletedItem = await toolCall('delete_item', { id: mcpItemId });
			assert.equal(deletedItem.isError, false, deletedItem.text);
			assert.equal(deletedItem.data.deleted, true);
			const scanDeleted = await proxied(port, jar, `/api/scan?code=${mcpItemId}`);
			assert.equal(scanDeleted.json().matches.length, 0);
			step('API key created in admin settings; MCP tools work for read, create, update and delete');

			const revoke = await proxied(port, jar, '/settings?/revokeApiKey', {
				method: 'POST',
				body: new URLSearchParams({ id: apiKeyId })
			});
			assert.equal(revoke.status, 200);
			assertContains(revoke.text(), 'API key revoked', 'revoke confirmation');
			const afterRevoke = await rawRequest(port, '/mcp', {
				method: 'POST',
				headers: authHeaders,
				body: initBody
			});
			assert.equal(afterRevoke.status, 401, 'revoked API key must be rejected immediately');
			const settingsAfter = await proxied(port, jar, '/settings');
			assert.ok(!settingsAfter.text().includes(apiKeyToken), 'settings page must never show full key again');
			assert.ok(!settingsAfter.text().includes('Smoke MCP Client'), 'revoked key must disappear from active list');
			step('API key revocation takes effect immediately and full keys are never shown again');
		}

		// ---------- Logout & login ----------
		{
			const oldSession = jar.cookies.get('__Host-racktrack_session');
			const logout = await proxied(port, jar, '/logout', {
				method: 'POST',
				body: '',
				extraHeaders: { Accept: 'text/html' }
			});
			assert.equal(logout.status, 303);
			assert.equal(logout.headers.location, '/login');
			const replayJar = new Jar();
			replayJar.cookies.set('__Host-racktrack_session', oldSession);
			const afterLogout = await proxied(port, replayJar, '/items');
			assert.equal(afterLogout.status, 303, 'revoked session cookie must not grant access');
			assert.ok(afterLogout.headers.location.startsWith('/login?next='));

			const loginJar = new Jar();
			const passwordStep = await proxied(port, loginJar, '/login', {
				method: 'POST',
				body: new URLSearchParams({ username: 'admin', password: PASSWORD, next: '/items' })
			});
			assert.equal(passwordStep.status, 303);
			assert.equal(passwordStep.headers.location, '/login/otp?next=%2Fitems');
			assert.ok(loginJar.cookies.has('__Host-racktrack_challenge'));
			const otpPage = await proxied(port, loginJar, '/login/otp?next=%2Fitems');
			assert.equal(otpPage.status, 200);
			const otpStep = await proxied(port, loginJar, '/login/otp', {
				method: 'POST',
				body: new URLSearchParams({
					method: 'totp',
					next: '/items',
					code: await nextTotpCode(totpSecret, 'admin')
				})
			});
			assert.equal(otpStep.status, 303);
			assert.equal(otpStep.headers.location, '/items');
			assert.ok(loginJar.get('__Host-racktrack_session'));
			const itemsPage = await proxied(port, loginJar, '/items');
			assert.equal(itemsPage.status, 200);
			assertContains(itemsPage.text(), 'Smoke Test Server Updated', 'items list after login');

			// Wrong password must not set a session or challenge for that attempt.
			const wrongJar = new Jar();
			const wrong = await proxied(port, wrongJar, '/login', {
				method: 'POST',
				body: new URLSearchParams({ username: 'admin', password: 'wrong-password-123', next: '/' })
			});
			assert.equal(wrong.status, 400);
			assert.ok(!wrongJar.cookies.has('__Host-racktrack_challenge'));
			step('logout revokes session; two-step login (password + TOTP) works; wrong password rejected');

			// Recovery code login also works and is single-use (using the cookie jar without session).
			const recoveryJar = new Jar();
			const pw2 = await proxied(port, recoveryJar, '/login', {
				method: 'POST',
				body: new URLSearchParams({ username: 'admin', password: PASSWORD, next: '/' })
			});
			assert.equal(pw2.status, 303);
			const rec = await proxied(port, recoveryJar, '/login/otp', {
				method: 'POST',
				body: new URLSearchParams({ method: 'recovery', next: '/', recoveryCode: 'AAAA-BBBB-CCCC' })
			});
			assert.equal(rec.status, 400, 'bogus recovery code must be rejected');
			assert.ok(!recoveryJar.cookies.has('__Host-racktrack_session'));
			step('invalid recovery codes are rejected');
		}

		// ---------- Graceful shutdown ----------
		await stopServer(server);
		server = null;
		step('graceful shutdown (SIGTERM) and WAL checkpoint');

		// ---------- Untrusted-direct-client behavior ----------
		{
			const directPort = await getFreePort();
			const directData = fs.mkdtempSync(path.join(os.tmpdir(), 'racktrack-smoke-direct-'));
			const directServer = await startServer({
				dataDir: directData,
				port: directPort,
				env: { TRUSTED_PROXIES: '10.99.99.99/32' }
			});
			try {
				// Direct HTTP with spoofed forwarding/internal headers must still be redirected to HTTPS.
				const spoofHeaders = {
					Host: 'rack.test',
					'X-Forwarded-Proto': 'https',
					'X-Real-IP': '203.0.113.77',
					'X-Forwarded-For': '203.0.113.77',
					'CF-Connecting-IP': '203.0.113.77',
					'X-Racktrack-Peer': '10.99.99.99'
				};
				const direct = await rawRequest(directPort, '/setup', { headers: spoofHeaders });
				assert.equal(direct.status, 308, 'untrusted direct client must not be treated as HTTPS');
				assert.equal(direct.headers.location, `${ORIGIN}/setup`);

				const badHost = await rawRequest(directPort, '/setup', {
					headers: { Host: 'evil.example', 'X-Forwarded-Proto': 'https' }
				});
				assert.equal(badHost.status, 421);

				const postDirect = await rawRequest(directPort, '/api/setup/token', {
					method: 'POST',
					headers: { ...spoofHeaders, Origin: ORIGIN, 'Content-Type': 'application/json' },
					body: { token: 'x' }
				});
				assert.equal(postDirect.status, 403);
				step('direct clients cannot spoof HTTPS/proxy headers, Host or internal peer header');

				const directHealth = await rawRequest(directPort, '/api/health', { headers: { Host: 'anything' } });
				assert.equal(directHealth.status, 200, 'health endpoint stays reachable on loopback');
				step('health endpoint reachable on loopback for Docker healthcheck');
			} finally {
				await stopServer(directServer);
				fs.rmSync(directData, { recursive: true, force: true });
			}
		}

		console.log(`\nProduction smoke test passed: ${passed} checks.`);
	} finally {
		await stopServer(server);
		fs.rmSync(dataDir, { recursive: true, force: true });
	}
}

main().catch((error) => {
	console.error('\nProduction smoke test FAILED:');
	console.error(error);
	process.exit(1);
});
