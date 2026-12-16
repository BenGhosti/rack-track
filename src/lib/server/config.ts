import fs from 'node:fs';
import path from 'node:path';
import {
	parseCidrList,
	type Cidr,
	type ClientIpHeader
} from './proxy';

export interface AppConfig {
	production: boolean;
	publicOrigin: string;
	publicHost: string;
	publicHostname: string;
	trustedProxies: Cidr[];
	clientIpHeader: ClientIpHeader;
	dataDir: string;
	dbPath: string;
	uploadsDir: string;
	backupsDir: string;
	setupTokenPath: string;
	cookiePrefix: string;
	secureCookies: boolean;
}

const HEADER_MODES: ClientIpHeader[] = ['x-real-ip', 'cf-connecting-ip', 'x-forwarded-for'];

export function parseConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
	const production = env.NODE_ENV === 'production';

	let publicOrigin = env.PUBLIC_ORIGIN?.trim();
	if (!publicOrigin) {
		if (production) throw new Error('PUBLIC_ORIGIN is required in production');
		publicOrigin = 'http://localhost:5173';
	}
	publicOrigin = publicOrigin.replace(/\/+$/, '');

	let url: URL;
	try {
		url = new URL(publicOrigin);
	} catch {
		throw new Error(`PUBLIC_ORIGIN is not a valid URL: "${publicOrigin}"`);
	}
	if (url.username || url.password) throw new Error('PUBLIC_ORIGIN must not contain credentials');
	if (url.pathname !== '/' || url.search || url.hash) {
		throw new Error('PUBLIC_ORIGIN must be an origin without path, query or hash');
	}
	if (production && url.protocol !== 'https:') {
		throw new Error('PUBLIC_ORIGIN must use https:// in production');
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		throw new Error('PUBLIC_ORIGIN must use http:// or https://');
	}

	const trustedRaw = env.TRUSTED_PROXIES?.trim() ?? '';
	if (production && !trustedRaw) {
		throw new Error('TRUSTED_PROXIES is required in production (comma-separated IPs/CIDRs)');
	}

	let trustedProxies: Cidr[];
	try {
		trustedProxies = parseCidrList(trustedRaw);
	} catch (error) {
		throw new Error(
			`TRUSTED_PROXIES is invalid: ${error instanceof Error ? error.message : String(error)}`
		);
	}

	const headerRaw = (env.CLIENT_IP_HEADER?.trim().toLowerCase() || 'x-real-ip') as ClientIpHeader;
	if (!HEADER_MODES.includes(headerRaw)) {
		throw new Error(`CLIENT_IP_HEADER must be one of: ${HEADER_MODES.join(', ')}`);
	}

	const dataDir = env.DATA_DIR?.trim()
		? path.resolve(env.DATA_DIR.trim())
		: production
			? '/config'
			: path.resolve(process.cwd(), 'data');

	return {
		production,
		publicOrigin: url.origin,
		publicHost: url.host,
		publicHostname: url.hostname,
		trustedProxies,
		clientIpHeader: headerRaw,
		dataDir,
		dbPath: path.join(dataDir, 'db', 'racktrack.sqlite'),
		uploadsDir: path.join(dataDir, 'uploads'),
		backupsDir: path.join(dataDir, 'backups'),
		setupTokenPath: path.join(dataDir, 'setup-token'),
		cookiePrefix: production ? '__Host-' : '',
		secureCookies: production
	};
}

export function getConfig(): AppConfig {
	return parseConfig(process.env);
}

export function ensureDataDirs(config: AppConfig): void {
	for (const dir of [
		config.dataDir,
		path.dirname(config.dbPath),
		config.uploadsDir,
		path.join(config.uploadsDir, 'items'),
		config.backupsDir
	]) {
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		// mkdir mode does not change pre-existing directories (e.g. created with umask 022).
		try {
			fs.chmodSync(dir, 0o700);
		} catch {
			// Non-POSIX filesystems (e.g. Windows dev machines) may not support chmod.
		}
	}
}
