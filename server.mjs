import http from 'node:http';

/**
 * RackTrack production server wrapper.
 *
 * Captures the real socket peer address, overwrites the internal peer header
 * (so clients can never spoof it), and only then hands the request to the
 * SvelteKit adapter-node handler.
 */
const INTERNAL_PEER_HEADER = 'x-racktrack-peer';

const isProduction = process.env.NODE_ENV === 'production';
let publicOrigin = process.env.PUBLIC_ORIGIN?.trim().replace(/\/+$/, '');

if (isProduction) {
	if (!publicOrigin) {
		console.error('[RackTrack] PUBLIC_ORIGIN is required in production (e.g. https://rack.example.com).');
		process.exit(1);
	}
	try {
		const url = new URL(publicOrigin);
		if (url.protocol !== 'https:') throw new Error('must use https://');
		if (url.username || url.password) throw new Error('must not contain credentials');
		if (url.pathname !== '/' || url.search || url.hash) throw new Error('must not contain a path, query or hash');
		publicOrigin = url.origin;
	} catch (error) {
		console.error(`[RackTrack] PUBLIC_ORIGIN is invalid: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	}
	if (!process.env.TRUSTED_PROXIES?.trim()) {
		console.error('[RackTrack] TRUSTED_PROXIES is required in production (comma-separated IPs/CIDRs, e.g. 192.168.1.10/32).');
		process.exit(1);
	}
}

process.env.RACKTRACK_SERVER_WRAPPER = '1';
if (publicOrigin) process.env.ORIGIN = publicOrigin;
process.env.BODY_SIZE_LIMIT ||= '40M';
const host = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || '3000');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
	console.error('[RackTrack] PORT must be a valid TCP port.');
	process.exit(1);
}

const { handler } = await import('./build/handler.js');
if (typeof handler !== 'function') {
	console.error('[RackTrack] Invalid build output: build/handler.js does not export a handler. Run "npm run build" first.');
	process.exit(1);
}

const server = http.createServer((req, res) => {
	const peer = req.socket.remoteAddress ?? '';
	delete req.headers[INTERNAL_PEER_HEADER];
	req.headers[INTERNAL_PEER_HEADER] = peer;
	handler(req, res, () => {
		if (!res.headersSent) {
			res.statusCode = 404;
			res.setHeader('content-type', 'text/plain; charset=utf-8');
			res.setHeader('x-content-type-options', 'nosniff');
		}
		res.end('Not found');
	});
});

// Bound slow uploads without dropping long export downloads.
server.headersTimeout = 65_000;
server.requestTimeout = 300_000;
server.keepAliveTimeout = 65_000;

server.on('error', (error) => {
	console.error('[RackTrack] HTTP server error:', error);
	process.exit(1);
});

server.listen(port, host, () => {
	console.log(JSON.stringify({
		ts: new Date().toISOString(),
		component: 'racktrack',
		event: 'server.listening',
		host,
		port,
		production: isProduction,
		origin: publicOrigin ?? null
	}));
});

let shuttingDown = false;
function shutdown(signal) {
	if (shuttingDown) return;
	shuttingDown = true;
	console.log(JSON.stringify({ ts: new Date().toISOString(), component: 'racktrack', event: 'server.shutdown', signal }));
	try {
		process.emit('racktrack:shutdown');
	} catch {
		// ignore
	}
	const forceTimer = setTimeout(() => process.exit(1), 10_000);
	forceTimer.unref();
	server.close(() => {
		process.exit(0);
	});
	// Stop keep-alive connections that would otherwise keep the server open.
	server.closeIdleConnections?.();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
