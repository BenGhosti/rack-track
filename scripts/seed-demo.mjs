#!/usr/bin/env node
/**
 * Seeds a fresh RackTrack instance with demo inventory data via the real HTTP API.
 * Intended for local UI testing only (never run against production data).
 *
 * Requires a running server at DEMO_URL (default http://localhost:3000) whose DATA_DIR
 * points at the same directory as this script's DATA_DIR.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';
import sharp from 'sharp';

const BASE = (process.env.DEMO_URL || 'http://localhost:3000').replace(/\/+$/, '');
const DATA_DIR = path.resolve(process.env.DATA_DIR || 'demo-data');
const LOGIN_FILE = path.join(DATA_DIR, 'demo-login.json');
const SEEDED_FLAG = path.join(DATA_DIR, '.demo-seeded');

const DEMO_USERNAME = process.env.DEMO_USERNAME || 'admin';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'RackTrack-Demo-2026!';

// ---------------------------------------------------------------------------
// Tiny HTTP client with cookie jar (Node fetch, manual redirects)
// ---------------------------------------------------------------------------

class Jar {
	constructor() {
		this.cookies = new Map();
	}
	store(response) {
		const list =
			typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
		for (const raw of list) {
			const [pair, ...attrParts] = raw.split(';');
			const index = pair.indexOf('=');
			const name = pair.slice(0, index).trim();
			const value = pair.slice(index + 1).trim();
			const attrs = attrParts.map((part) => part.trim().toLowerCase());
			if (!value || attrs.includes('max-age=0')) this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
	}
	header() {
		return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
	}
}

async function request(pathname, { method = 'GET', jar, body, headers = {} } = {}) {
	const finalHeaders = { ...headers };
	if (!['GET', 'HEAD'].includes(method)) finalHeaders.Origin = BASE;
	if (jar && jar.cookies.size > 0) finalHeaders.Cookie = jar.header();
	const response = await fetch(`${BASE}${pathname}`, {
		method,
		headers: finalHeaders,
		body,
		redirect: 'manual'
	});
	if (jar) jar.store(response);
	return response;
}

async function postForm(pathname, fields, jar, { accept = 'text/html' } = {}) {
	const form = new FormData();
	for (const [key, value] of Object.entries(fields)) {
		if (value === undefined || value === null) continue;
		form.set(key, String(value));
	}
	return request(pathname, {
		method: 'POST',
		jar,
		body: form,
		headers: { Accept: accept }
	});
}

async function postJson(pathname, payload, jar) {
	return request(pathname, {
		method: 'POST',
		jar,
		body: JSON.stringify(payload),
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' }
	});
}

// ---------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------

function decodeHtml(value) {
	return value
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&#x27;/g, "'")
		.replace(/&#x2F;/g, '/');
}

function parseSelectOptions(html, selectId) {
	const selectMatch = new RegExp(`<select[^>]*id="${selectId}"[^>]*>([\\s\\S]*?)</select>`).exec(
		html
	);
	if (!selectMatch) throw new Error(`Select #${selectId} not found in page`);
	const map = new Map();
	for (const match of selectMatch[1].matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)) {
		map.set(decodeHtml(match[2]).trim(), decodeHtml(match[1]));
	}
	return map;
}

function totpCode(secretBase32, username, timestamp = Date.now()) {
	return new TOTP({
		issuer: 'RackTrack',
		label: username,
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: Secret.fromBase32(secretBase32)
	}).generate({ timestamp });
}

// ---------------------------------------------------------------------------
// Demo photo generator (stylized product shots rendered locally with sharp)
// ---------------------------------------------------------------------------

function esc(value) {
	return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function shapesFor(kind, accent) {
	const led = (x, y, color = accent) => `<circle cx="${x}" cy="${y}" r="4" fill="${color}"/>`;
	const bays = [];
	const ports = [];
	switch (kind) {
		case 'rack': {
			for (let row = 0; row < 2; row++) {
				for (let col = 0; col < 6; col++) {
					bays.push(
						`<rect x="${330 + col * 88}" y="${230 + row * 96}" width="70" height="76" rx="6" fill="#0b1320" stroke="#3b4d63" stroke-width="2"/>` +
							`<rect x="${342 + col * 88}" y="${292 + row * 96}" width="46" height="5" rx="2.5" fill="${accent}" opacity="0.7"/>` +
							led(344 + col * 88, 246 + row * 96)
					);
				}
			}
			return (
				`<rect x="230" y="160" width="740" height="310" rx="20" fill="#111a27" stroke="#33465c" stroke-width="3"/>` +
				`<rect x="205" y="195" width="35" height="240" rx="8" fill="#0b121c" stroke="#2c3e52" stroke-width="2"/>` +
				`<rect x="960" y="195" width="35" height="240" rx="8" fill="#0b121c" stroke="#2c3e52" stroke-width="2"/>` +
				bays.join('') +
				`<rect x="330" y="420" width="520" height="8" rx="4" fill="${accent}" opacity="0.85"/>` +
				`<circle cx="900" cy="200" r="10" fill="none" stroke="#64748b" stroke-width="3"/>` +
				led(900, 430, '#34d399') +
				led(872, 430, '#38bdf8')
			);
		}
		case 'nas': {
			for (let i = 0; i < 4; i++) {
				bays.push(
					`<rect x="${368 + i * 112}" y="170" width="92" height="270" rx="10" fill="#0b1320" stroke="#3b4d63" stroke-width="2"/>` +
						`<rect x="${382 + i * 112}" y="190" width="64" height="10" rx="5" fill="#33465c"/>` +
						`<rect x="${382 + i * 112}" y="396" width="64" height="8" rx="4" fill="${accent}" opacity="0.8"/>` +
						led(414 + i * 112, 420, i === 2 ? '#fbbf24' : accent)
				);
			}
			return (
				`<rect x="300" y="120" width="600" height="380" rx="24" fill="#111a27" stroke="#33465c" stroke-width="3"/>` +
				bays.join('') +
				`<circle cx="840" cy="155" r="9" fill="${accent}"/>`
			);
		}
		case 'switch': {
			for (let i = 0; i < 12; i++) {
				for (let row = 0; row < 2; row++) {
					ports.push(
						`<rect x="${205 + i * 52}" y="${286 + row * 38}" width="38" height="26" rx="4" fill="#0b1320" stroke="#3b4d63" stroke-width="2"/>` +
							led(212 + i * 52, 280 + row * 38, i % 3 === 0 ? '#fbbf24' : accent)
					);
				}
			}
			return (
				`<rect x="150" y="230" width="900" height="170" rx="18" fill="#111a27" stroke="#33465c" stroke-width="3"/>` +
				`<rect x="150" y="230" width="900" height="18" rx="9" fill="${accent}" opacity="0.55"/>` +
				ports.join('') +
				`<rect x="880" y="290" width="44" height="28" rx="5" fill="#0b1320" stroke="#3b4d63" stroke-width="2"/>` +
				`<rect x="880" y="328" width="44" height="28" rx="5" fill="#0b1320" stroke="#3b4d63" stroke-width="2"/>` +
				`<circle cx="990" cy="270" r="8" fill="${accent}"/>`
			);
		}
		case 'ap': {
			return (
				`<circle cx="600" cy="320" r="190" fill="#e2e8f0" stroke="#94a3b8" stroke-width="6"/>` +
				`<circle cx="600" cy="320" r="132" fill="none" stroke="${accent}" stroke-width="10" opacity="0.85"/>` +
				`<circle cx="600" cy="320" r="40" fill="#cbd5e1" stroke="#64748b" stroke-width="3"/>` +
				led(600, 320, accent) +
				`<circle cx="600" cy="320" r="88" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.55"/>`
			);
		}
		case 'pi': {
			return (
				`<rect x="330" y="160" width="540" height="330" rx="20" fill="#0d3b2e" stroke="#1f6f55" stroke-width="4"/>` +
				`<rect x="405" y="215" width="120" height="100" rx="10" fill="#1f2937" stroke="#4b5563" stroke-width="3"/>` +
				`<text x="465" y="276" text-anchor="middle" fill="#94a3b8" font-family="Consolas, monospace" font-size="22">BCM2711</text>` +
				`<rect x="560" y="220" width="70" height="120" rx="8" fill="#94a3b8"/>` +
				`<rect x="650" y="240" width="120" height="70" rx="8" fill="#cbd5e1"/>` +
				`<rect x="380" y="355" width="110" height="80" rx="8" fill="#94a3b8"/>` +
				`<rect x="520" y="355" width="110" height="80" rx="8" fill="#94a3b8"/>` +
				`<rect x="690" y="360" width="125" height="65" rx="8" fill="#cbd5e1"/>` +
				[0, 1, 2, 3]
					.map((i) => `<rect x="${345 + i * 46}" y="150" width="24" height="34" rx="4" fill="#cbd5e1"/>`)
					.join('') +
				led(370, 180, accent) +
				led(400, 180, '#34d399')
			);
		}
		case 'laptop': {
			return (
				`<rect x="345" y="165" width="510" height="315" rx="16" fill="#0b1320" stroke="#475569" stroke-width="4"/>` +
				`<rect x="365" y="185" width="470" height="275" rx="8" fill="url(#screen)"/>` +
				`<rect x="395" y="225" width="230" height="18" rx="9" fill="${accent}" opacity="0.9"/>` +
				`<rect x="395" y="258" width="170" height="12" rx="6" fill="#94a3b8" opacity="0.6"/>` +
				`<rect x="395" y="282" width="200" height="12" rx="6" fill="#94a3b8" opacity="0.4"/>` +
				`<rect x="680" y="225" width="120" height="130" rx="10" fill="${accent}" opacity="0.25" stroke="${accent}" stroke-width="2"/>` +
				`<g stroke="#94a3b8" stroke-width="2" opacity="0.6">${[0, 1, 2]
					.map((row) => `<line x1="380" y1="${505 + row * 14}" x2="820" y2="${505 + row * 14}"/>`)
					.join('')}</g>` +
				`<path d="M320 480 H880 L930 545 Q935 555 920 555 H280 Q265 555 270 545 Z" fill="#1e293b" stroke="#475569" stroke-width="3"/>`
			);
		}
		case 'drive': {
			return (
				`<rect x="360" y="185" width="480" height="270" rx="20" fill="#111a27" stroke="#475569" stroke-width="4"/>` +
				`<rect x="400" y="225" width="400" height="88" rx="10" fill="${accent}" opacity="0.9"/>` +
				`<text x="600" y="279" text-anchor="middle" fill="#06121a" font-family="Segoe UI, Arial, sans-serif" font-size="30" font-weight="700">${esc(kind === 'drive' ? 'SSD' : 'HDD')}</text>` +
				`<rect x="400" y="335" width="240" height="14" rx="7" fill="#33465c"/>` +
				`<rect x="400" y="362" width="160" height="14" rx="7" fill="#33465c" opacity="0.7"/>` +
				led(790, 215, accent) +
				led(815, 215, '#94a3b8')
			);
		}
		case 'hdd': {
			return (
				`<rect x="350" y="165" width="500" height="300" rx="20" fill="#1e293b" stroke="#64748b" stroke-width="4"/>` +
				`<circle cx="540" cy="315" r="112" fill="#334155" stroke="#94a3b8" stroke-width="4"/>` +
				`<circle cx="540" cy="315" r="38" fill="#0f172a" stroke="#64748b" stroke-width="4"/>` +
				`<circle cx="540" cy="315" r="92" fill="none" stroke="${accent}" stroke-width="3" opacity="0.55"/>` +
				`<path d="M760 445 L690 350 L590 328" fill="none" stroke="#cbd5e1" stroke-width="12" stroke-linecap="round"/>` +
				`<circle cx="590" cy="328" r="12" fill="${accent}"/>` +
				[0, 1, 2, 3].map((i) => `<circle cx="${750}" cy="${205 + i * 28}" r="5" fill="#64748b"/>`).join('')
			);
		}
		case 'psu': {
			return (
				`<rect x="320" y="180" width="560" height="300" rx="22" fill="#111a27" stroke="#475569" stroke-width="4"/>` +
				`<circle cx="500" cy="330" r="105" fill="#0b1320" stroke="${accent}" stroke-width="6"/>` +
				[0, 1, 2, 3, 4, 5].map((i) => {
					const angle = (i * Math.PI) / 3;
					return `<ellipse cx="${500 + Math.cos(angle) * 42}" cy="${330 + Math.sin(angle) * 42}" rx="28" ry="14" fill="#33465c" transform="rotate(${(i * 60) % 360} ${500 + Math.cos(angle) * 42} ${330 + Math.sin(angle) * 42})"/>`;
				}).join('') +
				`<circle cx="500" cy="330" r="20" fill="${accent}"/>` +
				`<text x="720" y="310" text-anchor="middle" fill="#e2e8f0" font-family="Segoe UI, Arial, sans-serif" font-size="44" font-weight="700">750W</text>` +
				`<text x="720" y="345" text-anchor="middle" fill="#94a3b8" font-family="Consolas, monospace" font-size="20">80+ GOLD</text>` +
				led(720, 385, accent) +
				led(752, 385, '#fbbf24')
			);
		}
		case 'old': {
			return (
				`<rect x="240" y="175" width="720" height="280" rx="18" fill="#1a1f2b" stroke="#4b5563" stroke-width="3"/>` +
				`<rect x="240" y="175" width="720" height="26" rx="13" fill="#f59e0b" opacity="0.75"/>` +
				[0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
					`<rect x="${320 + i * 82}" y="245" width="64" height="165" rx="6" fill="#0b1320" stroke="#374151" stroke-width="2"/>` +
					`<rect x="${332 + i * 82}" y="380" width="40" height="6" rx="3" fill="#f59e0b" opacity="0.6"/>`
				).join('') +
				led(920, 215, '#f59e0b')
			);
		}
		default:
			return (
				`<rect x="330" y="180" width="540" height="280" rx="22" fill="#111a27" stroke="#475569" stroke-width="4"/>` +
				`<rect x="390" y="240" width="420" height="22" rx="11" fill="${accent}" opacity="0.85"/>` +
				`<rect x="390" y="286" width="280" height="16" rx="8" fill="#33465c"/>` +
				led(820, 360, accent)
			);
	}
}

async function renderPhoto({ kind, title, subtitle, accent = '#2dd4bf' }) {
	const shapes = shapesFor(kind, accent);
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800">
	<defs>
		<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0a121c"/><stop offset="1" stop-color="#132235"/></linearGradient>
		<radialGradient id="glow" cx="50%" cy="40%" r="62%"><stop offset="0" stop-color="${accent}" stop-opacity="0.30"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
		<linearGradient id="screen" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0f2a3d"/><stop offset="1" stop-color="#111827"/></linearGradient>
		<pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M 48 0 L 0 0 0 48" fill="none" stroke="#ffffff" stroke-opacity="0.045" stroke-width="1"/></pattern>
		<filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="20" stdDeviation="24" flood-color="#000000" flood-opacity="0.5"/></filter>
	</defs>
	<rect width="1200" height="800" fill="url(#bg)"/>
	<rect width="1200" height="800" fill="url(#grid)"/>
	<rect width="1200" height="800" fill="url(#glow)"/>
	<g filter="url(#shadow)">${shapes}</g>
	<rect x="0" y="600" width="1200" height="200" fill="#070c12" opacity="0.55"/>
	<text x="70" y="688" fill="#f1f5f9" font-family="Segoe UI, Arial, sans-serif" font-size="42" font-weight="700">${esc(title)}</text>
	<text x="70" y="734" fill="#94a3b8" font-family="Segoe UI, Arial, sans-serif" font-size="24">${esc(subtitle)}</text>
	<circle cx="1092" cy="92" r="9" fill="${accent}"/>
	<text x="1072" y="98" text-anchor="end" fill="#94a3b8" font-family="Consolas, monospace" font-size="20" letter-spacing="2">RACKTRACK DEMO</text>
	</svg>`;
	return sharp(Buffer.from(svg)).jpeg({ quality: 86 }).toBuffer();
}

// ---------------------------------------------------------------------------
// Demo content
// ---------------------------------------------------------------------------

const LOCATIONS = [
	['Home', null],
	['Office', 'Home'],
	['Rack 1', 'Home / Office'],
	['Desk', 'Home / Office'],
	['Basement', 'Home'],
	['Shelf A', 'Home / Basement'],
	['Shelf B', 'Home / Basement'],
	['Boxes', 'Home / Basement'],
	['Box 1', 'Home / Basement / Boxes'],
	['Box 2', 'Home / Basement / Boxes']
];

const ITEMS = [
	{
		key: 'server',
		name: 'Dell PowerEdge R720',
		category: 'Server',
		status: 'in_use',
		usage: 'Home / Office / Rack 1',
		storage: '',
		manufacturer: 'Dell',
		model: 'PowerEdge R720',
		serial: '9G7T2X1',
		notes:
			'Proxmox VE 8 host\n2x Xeon E5-2670, 128 GB ECC, 8x 3.5" bays\nVMs: Home Assistant, Nextcloud, RackTrack',
		photos: [
			{ kind: 'rack', title: 'PowerEdge R720', subtitle: '2U rack server · front view', accent: '#2dd4bf', fileName: 'r720-front.jpg' },
			{ kind: 'rack', title: 'PowerEdge R720', subtitle: 'Drive bays and status LEDs', accent: '#38bdf8', fileName: 'r720-bays.jpg' }
		]
	},
	{
		key: 'nas',
		name: 'Synology DS920+',
		category: 'Storage',
		status: 'in_use',
		usage: 'Home / Office / Rack 1',
		storage: '',
		manufacturer: 'Synology',
		model: 'DS920+',
		serial: '21B0N12345',
		barcode: '4711174723717',
		notes: '4x 4 TB WD Red in SHR\nBackups, media library and Time Machine',
		photos: [
			{ kind: 'nas', title: 'Synology DS920+', subtitle: '4-bay NAS · 16 TB raw', accent: '#a78bfa', fileName: 'ds920.jpg' }
		]
	},
	{
		key: 'switch',
		name: 'MikroTik CRS326-24G-2S+RM',
		category: 'Networking',
		status: 'in_use',
		usage: 'Home / Office / Rack 1',
		storage: '',
		manufacturer: 'MikroTik',
		model: 'CRS326-24G-2S+RM',
		serial: 'MT8A2C9F1',
		notes: '24x GbE + 2x SFP+ managed switch\nRouterOS with VLANs for LAN, IoT and Guest',
		photos: [
			{ kind: 'switch', title: 'CRS326-24G-2S+RM', subtitle: 'Managed switch · 24 ports + 2 SFP+', accent: '#38bdf8', fileName: 'crs326.jpg' }
		]
	},
	{
		key: 'ap',
		name: 'Ubiquiti UniFi U6-Pro',
		category: 'Networking',
		status: 'in_use',
		usage: 'Home / Office',
		storage: '',
		manufacturer: 'Ubiquiti',
		model: 'U6-Pro',
		serial: 'UBNT-4F2A9',
		notes: 'Ceiling access point, Wi-Fi 6\nPowered by PoE from the MikroTik switch',
		photos: [
			{ kind: 'ap', title: 'UniFi U6-Pro', subtitle: 'Wi-Fi 6 access point', accent: '#22d3ee', fileName: 'u6-pro.jpg' }
		]
	},
	{
		key: 'pi',
		name: 'Raspberry Pi 4 Model B 8GB',
		category: 'Server',
		status: 'in_use',
		usage: 'Home / Office / Desk',
		storage: '',
		manufacturer: 'Raspberry Pi',
		model: '4 Model B',
		serial: '10000000A1B2C3D4',
		notes: 'Pi-hole, Unbound and node_exporter\nBoots from USB SSD, passive case',
		photos: [
			{ kind: 'pi', title: 'Raspberry Pi 4', subtitle: '8 GB · DNS & monitoring node', accent: '#34d399', fileName: 'pi4.jpg' }
		]
	},
	{
		key: 'laptop',
		name: 'Lenovo ThinkPad T14 Gen 3',
		category: 'End Devices',
		status: 'in_use',
		usage: 'Home / Office / Desk',
		storage: '',
		manufacturer: 'Lenovo',
		model: 'ThinkPad T14 Gen 3',
		serial: 'PF3ABC12',
		notes: 'Work laptop · Fedora 42\n32 GB RAM, 1 TB NVMe, docked via WD19S',
		photos: [
			{ kind: 'laptop', title: 'ThinkPad T14 Gen 3', subtitle: '14" laptop · 32 GB / 1 TB', accent: '#f472b6', fileName: 't14.jpg' }
		]
	},
	{
		key: 'ram',
		name: 'RAM-Kit 128GB DDR3 ECC (8x 16GB)',
		category: 'PC Components',
		status: 'in_use',
		parentKey: 'server',
		manufacturer: 'Samsung',
		model: 'M393B2G70BH0',
		serial: '',
		notes: '8x 16 GB registered ECC modules installed in the PowerEdge R720',
		photos: []
	},
	{
		key: 'hba',
		name: 'Dell H310 HBA (IT mode)',
		category: 'PC Components',
		status: 'in_use',
		parentKey: 'server',
		manufacturer: 'Dell',
		model: 'PERC H310',
		serial: 'H310-IT-0042',
		notes: 'Crossflashed to IT mode for ZFS passthrough',
		photos: []
	},
	{
		key: 'ssd',
		name: 'Samsung 870 EVO 1TB',
		category: 'Storage',
		status: 'stored',
		usage: '',
		storage: 'Home / Basement / Shelf A',
		manufacturer: 'Samsung',
		model: 'MZ-77E1T0',
		serial: 'S6PNNX0T123',
		barcode: '8806091089898',
		notes: 'Cold spare SSD, unopened',
		photos: [
			{ kind: 'drive', title: 'Samsung 870 EVO 1TB', subtitle: '2.5" SATA SSD · spare', accent: '#2dd4bf', fileName: '870-evo.jpg' }
		]
	},
	{
		key: 'hdd',
		name: 'WD Red Plus 4TB',
		category: 'Storage',
		status: 'stored',
		usage: '',
		storage: 'Home / Basement / Shelf B',
		manufacturer: 'Western Digital',
		model: 'WD40EFPX',
		serial: 'WD-WCC7K1ABCDEF',
		barcode: '0718037876543',
		notes: 'Replacement disk for the NAS',
		photos: [
			{ kind: 'hdd', title: 'WD Red Plus 4TB', subtitle: '3.5" NAS HDD · cold spare', accent: '#f59e0b', fileName: 'wd-red.jpg' }
		]
	},
	{
		key: 'spare-switch',
		name: 'TP-Link TL-SG108E',
		category: 'Networking',
		status: 'stored',
		usage: '',
		storage: 'Home / Basement / Boxes / Box 2',
		manufacturer: 'TP-Link',
		model: 'TL-SG108E',
		serial: '2234A1B2C3',
		notes: '8-port managed switch, spare for LAN parties',
		photos: [
			{ kind: 'switch', title: 'TL-SG108E', subtitle: '8-port gigabit switch · spare', accent: '#60a5fa', fileName: 'tl-sg108e.jpg' }
		]
	},
	{
		key: 'psu',
		name: 'Corsair RM750x PSU',
		category: 'PC Components',
		status: 'defective',
		usage: '',
		storage: 'Home / Basement / Boxes / Box 2',
		manufacturer: 'Corsair',
		model: 'RM750x',
		serial: 'CP-9020179-NA',
		notes: 'Fan rattling under load - check RMA / warranty',
		photos: [
			{ kind: 'psu', title: 'Corsair RM750x', subtitle: '750 W · defective, fan noise', accent: '#fb7185', fileName: 'rm750x.jpg' }
		]
	},
	{
		key: 'cable',
		name: 'USB-C to DisplayPort Cable 2m',
		quantity: 4,
		category: 'Cables & Accessories',
		status: 'stored',
		usage: '',
		storage: 'Home / Basement / Boxes / Box 1',
		manufacturer: 'Cable Matters',
		model: 'USB-C to DP 1.4',
		serial: '',
		barcode: '0192211000000',
		notes: '4K60 Hz, 2 m\nSpare for the ThinkPad dock',
		photos: []
	},
	{
		key: 'oldserver',
		name: 'HP ProLiant DL380 G7',
		category: 'Server',
		status: 'retired',
		usage: '',
		storage: 'Home / Basement / Shelf B',
		manufacturer: 'HP',
		model: 'ProLiant DL380 G7',
		serial: 'USE041XYZW',
		notes: 'Retired in 2026 - kept for spare parts (rails, PSUs)',
		photos: [
			{ kind: 'old', title: 'ProLiant DL380 G7', subtitle: 'Retired · parts donor', accent: '#f59e0b', fileName: 'dl380.jpg' }
		]
	}
];

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

async function waitForServer() {
	for (let i = 0; i < 80; i++) {
		try {
			const response = await fetch(`${BASE}/api/health`);
			if (response.ok) return;
		} catch {
			// not up yet
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error(`Server at ${BASE} is not reachable`);
}

function fail(message) {
	console.error(`\n[seed-demo] ${message}`);
	process.exit(1);
}

async function main() {
	await waitForServer();

	if (fs.existsSync(SEEDED_FLAG) && fs.existsSync(LOGIN_FILE)) {
		const login = JSON.parse(fs.readFileSync(LOGIN_FILE, 'utf8'));
		console.log('[seed-demo] Demo data already present - reusing existing demo login.');
		console.log(`[seed-demo] Login: ${login.username} / ${login.password} · TOTP secret: ${login.totpSecret}`);
		return;
	}

	const jar = new Jar();
	const setupPage = await request('/setup', { jar });
	const setupHtml = await setupPage.text();
	if (!setupHtml.includes('Enter your setup token')) {
		fail(
			'This RackTrack instance is already configured with an admin account. Delete the demo-data folder (or use a fresh DATA_DIR) to create a new demo instance.'
		);
	}

	const tokenFile = path.join(DATA_DIR, 'setup-token');
	if (!fs.existsSync(tokenFile)) fail(`Setup token file not found: ${tokenFile}`);
	const setupToken = fs.readFileSync(tokenFile, 'utf8').trim();

	let response = await postJson('/api/setup/token', { token: setupToken }, jar);
	if (!response.ok) fail(`Setup token step failed: ${response.status} ${await response.text()}`);
	response = await postJson(
		'/api/setup/account',
		{ username: DEMO_USERNAME, password: DEMO_PASSWORD, confirmPassword: DEMO_PASSWORD },
		jar
	);
	if (!response.ok) fail(`Setup account step failed: ${response.status} ${await response.text()}`);
	const accountJson = await response.json();
	const totpSecret = accountJson.totp.secret;

	response = await postJson(
		'/api/setup/confirm',
		{ code: totpCode(totpSecret, DEMO_USERNAME) },
		jar
	);
	if (!response.ok) fail(`Setup confirm step failed: ${response.status} ${await response.text()}`);
	const confirmJson = await response.json();

	const loginInfo = {
		url: BASE,
		username: DEMO_USERNAME,
		password: DEMO_PASSWORD,
		totpSecret,
		totpUri: accountJson.totp.otpauthUrl ?? `otpauth://totp/RackTrack:${DEMO_USERNAME}?secret=${totpSecret}&issuer=RackTrack`,
		recoveryCodes: confirmJson.recoveryCodes,
		totpCommand: 'python scripts/demo_totp.py',
		createdAt: new Date().toISOString()
	};
	fs.writeFileSync(LOGIN_FILE, JSON.stringify(loginInfo, null, 2));
	await QRCode.toFile(path.join(DATA_DIR, 'totp-qr.png'), loginInfo.totpUri, { width: 320, margin: 1 });
	fs.writeFileSync(
		path.join(DATA_DIR, 'demo-login.txt'),
		[
			'RackTrack local demo login',
			'============================',
			`URL:        ${BASE}`,
			`Username:   ${DEMO_USERNAME}`,
			`Password:   ${DEMO_PASSWORD}`,
			`TOTP secret: ${totpSecret}`,
			'',
			'Current authenticator code:  python scripts/demo_totp.py',
			'TOTP QR code image:          demo-data/totp-qr.png',
			`Recovery codes:              ${loginInfo.recoveryCodes.join(', ')}`,
			'',
			'Dev/demo mode: plain HTTP on localhost, single local admin, no nginx/Cloudflare.'
		].join('\n') + '\n'
	);
	console.log('[seed-demo] Admin account created and demo login written to demo-data/demo-login.json');

	// Custom category.
	response = await postForm('/settings?/createCategory', { name: 'End Devices' }, jar);
	if (response.status >= 400) fail(`Creating category failed: ${response.status}`);

	// Locations.
	const ensureLocationsHtml = async () => (await request('/locations', { jar })).text();
	let locationsHtml = await ensureLocationsHtml();
	for (const [name, parentPath] of LOCATIONS) {
		const parentOptions = parseSelectOptions(locationsHtml, 'new-location-parent');
		let parentId = '';
		if (parentPath) {
			parentId = parentOptions.get(parentPath) ?? '';
			if (!parentId) fail(`Parent location "${parentPath}" not found while creating "${name}"`);
		}
		response = await postForm('/locations?/create', { name, parentId }, jar);
		if (response.status !== 303) {
			fail(`Creating location "${name}" failed: ${response.status} ${(await response.text()).slice(0, 300)}`);
		}
		locationsHtml = await ensureLocationsHtml();
	}
	console.log(`[seed-demo] Created ${LOCATIONS.length} locations`);

	// Parse item form options.
	let formHtml = await (await request('/items/new', { jar })).text();
	const categoryOptions = parseSelectOptions(formHtml, 'item-category');
	const usageOptions = parseSelectOptions(formHtml, 'item-usage');
	const storageOptions = parseSelectOptions(formHtml, 'item-storage');

	const itemIds = {};
	for (const item of ITEMS) {
		const categoryId = categoryOptions.get(item.category);
		if (!categoryId) fail(`Category "${item.category}" not found`);
		const usageId = item.usage ? (usageOptions.get(item.usage) ?? '') : '';
		const storageId = item.storage ? (storageOptions.get(item.storage) ?? '') : '';
		if (item.usage && !usageId) fail(`Usage location "${item.usage}" not found for "${item.name}"`);
		if (item.storage && !storageId) fail(`Storage location "${item.storage}" not found for "${item.name}"`);

		const form = new FormData();
		form.set('name', item.name);
		form.set('quantity', String(item.quantity ?? 1));
		form.set('categoryId', categoryId);
		form.set('status', item.status);
		form.set('usageLocationId', usageId);
		form.set('storageLocationId', storageId);
		form.set('parentItemId', item.parentKey ? (itemIds[item.parentKey] ?? '') : '');
		form.set('manufacturer', item.manufacturer ?? '');
		form.set('model', item.model ?? '');
		form.set('serialNumber', item.serial ?? '');
		form.set('barcode', item.barcode ?? '');
		form.set('notes', item.notes ?? '');
		for (const photo of item.photos ?? []) {
			const buffer = await renderPhoto(photo);
			form.append('photos', new Blob([buffer], { type: 'image/jpeg' }), photo.fileName);
		}
		response = await request('/items/new', {
			method: 'POST',
			jar,
			body: form,
			headers: { Accept: 'text/html' }
		});
		const location = response.headers.get('location') ?? '';
		const match = /^\/items\/([0-9A-HJKMNP-TV-Z]{12})\?created=1$/.exec(location);
		if (response.status !== 303 || !match) {
			fail(
				`Creating item "${item.name}" failed: ${response.status} ${location} ${(await response.text()).slice(0, 300)}`
			);
		}
		itemIds[item.key] = match[1];
		const photoCount = item.photos?.length ?? 0;
		console.log(
			`[seed-demo] Created "${item.name}" (${match[1]})${photoCount ? ` with ${photoCount} photo${photoCount === 1 ? '' : 's'}` : ''}`
		);
	}

	fs.writeFileSync(SEEDED_FLAG, new Date().toISOString());
	console.log(`\n[seed-demo] Done: ${ITEMS.length} items, ${LOCATIONS.length} locations, 1 custom category.`);
	console.log('[seed-demo] Demo login is stored in demo-data/demo-login.json and demo-data/demo-login.txt');
}

main().catch((error) => {
	console.error('[seed-demo] Failed:', error);
	process.exit(1);
});
