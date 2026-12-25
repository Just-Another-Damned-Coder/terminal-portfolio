import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const serveDir = path.resolve(process.env.SERVE_DIR || path.join(projectRoot, 'build'));
const port = Number(process.env.PORT || 4173);

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.wasm': 'application/wasm',
    '.pf_meta': 'application/octet-stream',
    '.pf_fragment': 'application/octet-stream',
    '.pf_index': 'application/octet-stream',
    '.pagefind': 'application/octet-stream'
};

function getMimeType(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    return MIME_TYPES[ext] || 'application/octet-stream';
}

async function safeStat(filePath) {
    try {
        return await stat(filePath);
    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
    }
}

function send404(res, method) {
    const body = '404 Not Found\n';
    res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
    });
    res.end(method === 'HEAD' ? undefined : body);
}

const server = http.createServer(async (req, res) => {
    try {
        const method = req.method || 'GET';
        if (method !== 'GET' && method !== 'HEAD') {
            res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Method Not Allowed\n');
            return;
        }

        const requestUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
        let pathname;
        try {
            pathname = decodeURIComponent(requestUrl.pathname);
        } catch {
            res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Bad Request\n');
            return;
        }

        // Reject null bytes and resolve strictly within serveDir.
        if (pathname.includes('\0')) {
            res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Bad Request\n');
            return;
        }

        const relative = pathname.replace(/^\/+/, '');
        const resolved = path.resolve(serveDir, relative);
        if (resolved !== serveDir && !resolved.startsWith(`${serveDir}${path.sep}`)) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Forbidden\n');
            return;
        }

        const info = await safeStat(resolved);
        let filePath = null;

        if (info?.isFile()) {
            filePath = resolved;
        } else if (info?.isDirectory()) {
            const indexFile = path.join(resolved, 'index.html');
            const indexInfo = await safeStat(indexFile);
            if (indexInfo?.isFile()) {
                if (!pathname.endsWith('/')) {
                    res.writeHead(301, { Location: `${requestUrl.pathname}/${requestUrl.search}` });
                    res.end();
                    return;
                }
                filePath = indexFile;
            }
        } else if (!path.extname(pathname)) {
            const trimmed = resolved.replace(/\/+$/, '');
            const htmlInfo = await safeStat(`${trimmed}.html`);
            if (htmlInfo?.isFile()) {
                filePath = `${trimmed}.html`;
            }
        }

        // Mirror .htaccess: real HTTP 404 for missing /blogs/* paths or asset files; 200.html fallback for SPA routes.
        if (!filePath && !/^\/blogs(?:\/|$)/.test(pathname) && !path.extname(pathname)) {
            const fallbackFile = path.join(serveDir, '200.html');
            const fallbackInfo = await safeStat(fallbackFile);
            if (fallbackInfo?.isFile()) {
                filePath = fallbackFile;
            }
        }

        if (!filePath) {
            send404(res, method);
            return;
        }

        const data = await readFile(filePath);
        res.writeHead(200, {
            'Content-Type': getMimeType(filePath),
            'Content-Length': data.byteLength,
            'Cache-Control': 'no-cache'
        });
        res.end(method === 'HEAD' ? undefined : data);
    } catch (error) {
        console.error('Static server error:', error);
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error\n');
    }
});

server.listen(port, '127.0.0.1', () => {
    console.log(`Serving ${serveDir} at http://127.0.0.1:${port}/`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        server.close(() => process.exit(0));
    });
}
