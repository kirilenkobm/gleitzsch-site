import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { promisify } from 'node:util';

const files = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/style.css', ['style.css', 'text/css']],
    ['/starter.jpg', ['starter.jpg', 'image/jpeg']],
    ...['editor.js', 'link.js', 'render.js', 'catalog.js', 'still.js'].map(name =>
        ['/' + name, [name, 'text/javascript; charset=utf-8']]),
]);

const headers = {
    'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; " +
        "img-src 'self' blob:; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), display-capture=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
};

export async function launchBrowser(url) {
    await promisify(execFile)('/usr/bin/open', [url], { timeout: 8000 });
}

// Each edit has an independent ephemeral port. The fragment is consumed by the
// tab, never sent to the model, and different from the public MCP edit handle.
export async function createViewer(session) {
    const key = randomBytes(32).toString('base64url');
    const waiting = new Set();
    let origin;
    let lastSeen = 0;

    function send(response, status, value) {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(value === undefined ? undefined : JSON.stringify(value));
    }

    function notify() {
        for (const response of waiting) send(response, 200, session.snapshot());
        waiting.clear();
    }

    function handle(request, response) {
        for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
        const h = request.headers;
        const path = request.url;
        if ('http://' + h.host !== origin || (h.origin && h.origin !== origin) ||
            (h['sec-fetch-site'] && !['same-origin', 'none'].includes(h['sec-fetch-site']))) {
            return send(response, 403);
        }
        // No endpoint accepts a request body. Only two integers can be changed
        // by the browser: selection and its expected recipe revision.
        if (h['transfer-encoding'] || (h['content-length'] && h['content-length'] !== '0')) {
            return send(response, 413);
        }
        if (request.method === 'GET' && files.has(path)) {
            const [file, type] = files.get(path);
            const bytes = readFileSync(new URL('./ui/' + file, import.meta.url));
            response.writeHead(200, { 'Content-Type': type });
            return response.end(bytes);
        }
        if (h.authorization !== 'Bearer ' + key) return send(response, 403);
        const revision = h['x-revision'];
        if (!/^(0|[1-9][0-9]{0,14})$/.test(revision)) return send(response, 400);
        if (request.method === 'GET' && path === '/state') {
            lastSeen = Date.now();
            const state = session.snapshot();
            if (Number(revision) !== state.revision || h['x-initial'] === '1') return send(response, 200, state);
            if (waiting.size >= 8) return send(response, 429);
            waiting.add(response);
            const timeout = setTimeout(() => send(response, 204), 18000);
            response.once('close', () => {
                clearTimeout(timeout);
                waiting.delete(response);
            });
            return;
        }
        if (request.method === 'POST' && path === '/select' && h.origin === origin) {
            if (!/^[123]$/.test(h['x-index'])) return send(response, 400);
            try {
                const state = session.select(Number(h['x-index']), Number(revision));
                notify();
                return send(response, 200, state);
            } catch {
                return send(response, 409, session.snapshot());
            }
        }
        send(response, 404);
    }

    const server = createServer((request, response) => {
        try {
            handle(request, response);
        } catch {
            if (response.headersSent) response.destroy();
            else send(response, 500);
        }
    });
    server.maxConnections = 32;
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    origin = 'http://127.0.0.1:' + server.address().port;
    return {
        url: origin + '/#' + key,
        connected: () => waiting.size > 0 || Date.now() - lastSeen < 25000,
        notify,
        close() {
            server.close();
            server.closeAllConnections();
        },
    };
}
