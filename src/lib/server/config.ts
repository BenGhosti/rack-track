import fs from 'node:fs';
import path from 'node:path';
import {
	parseCidrList,
	type Cidr,
	type ClientIpHeader
} from './proxy';

export interface AiConfig {
	/** Full OpenAI-compatible chat completions endpoint, or null when not configured. */
	apiUrl: string | null;
	/** Model name sent to the provider (optional for providers that pick a default). */
	model: string | null;
	/** Bearer token sent to the provider. Never expose this to the browser. */
	apiKey: string | null;
	configured: boolean;
}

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
	ai: AiConfig;
}

const HEADER_MODES: ClientIpHeader[] = ['x-real-ip', 'cf-connecting-ip', 'x-forwarded-for'];
// Google's official "latest" alias for Flash-Lite: it keeps the same name while
// Google hot-swaps the underlying model (with advance notice). Pin a specific
// stable model via AI_MODEL if you prefer fixed versions.
const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';

function parseAiConfig(env: NodeJS.ProcessEnv): AiConfig {
	const rawUrl = env.AI_API_URL?.trim() ?? '';
	const apiKey = env.AI_API_KEY?.trim() || null;
	const rawModel = env.AI_MODEL?.trim() || null;
	if (!rawUrl) {
		return { apiUrl: null, model: rawModel, apiKey, configured: false };
	}

	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		throw new Error('AI_API_URL is not a valid URL');
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		throw new Error('AI_API_URL must use http:// or https://');
	}
	if (url.username || url.password) {
		throw new Error('AI_API_URL must not contain credentials; use AI_API_KEY instead');
	}
	url.hash = '';

	// Accept either a base URL (e.g. https://host/v1) or the full /chat/completions endpoint.
	let pathname = url.pathname.replace(/\/+$/, '');
	if (!pathname.endsWith('/chat/completions')) pathname = `${pathname}/chat/completions`;
	url.pathname = pathname;

	let model = rawModel;
	if (!model && url.hostname === 'generativelanguage.googleapis.com') {
		model = DEFAULT_GEMINI_MODEL;
	}

	return {
		apiUrl: url.toString(),
		model,
		apiKey,
		configured: true
	};
}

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
		secureCookies: production,
		ai: parseAiConfig(env)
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
		path.join(config.uploadsDir, 'chat'),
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
