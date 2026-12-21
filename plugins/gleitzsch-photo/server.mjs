import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { createTools } from './tools.mjs';

const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const { name, version } = read('./plugin.json');
const api = createTools(read('./catalog.json'));
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

// MCP stdio with the initialize handshake. Newer clients can negotiate this
// generation via the standard method-not-found fallback for server/discover.
async function handle(request) {
    const { method, params } = request;
    switch (method) {
        case 'initialize':
            return { result: {
                protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
                capabilities: { tools: { listChanged: false } }, serverInfo: { name, version },
                instructions: 'Choose photos in the local browser tab. Use gleitzsch_state then gleitzsch_edit on the same session. Never request media or paths. No pixels are returned.',
            } };
        case 'ping':
            return { result: {} };
        case 'tools/list':
            return { result: { tools: api.tools } };
        case 'tools/call':
            if (!api.tools.some(t => t.name === params?.name)) {
                return { error: { code: -32602, message: 'Unknown tool' } };
            }
            try {
                const data = await api.call(params.name, params.arguments === undefined ? {} : params.arguments);
                return { result: { content: [{ type: 'text', text: JSON.stringify(data) }] } };
            } catch (error) {
                return { result: { isError: true, content: [{ type: 'text', text: error.message }] } };
            }
        default:
            return { error: { code: -32601, message: 'Method not found' } };
    }
}

function send(id, data) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...data }) + '\n');
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
try {
    for await (const line of input) {
        let request;
        try {
            request = JSON.parse(line);
        } catch {
            send(null, { error: { code: -32700, message: 'Parse error' } });
            continue;
        }
        if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') {
            send(null, { error: { code: -32600, message: 'Invalid Request' } });
        } else if (Object.hasOwn(request, 'id')) {
            send(request.id, await handle(request));
        }
    }
} finally {
    api.close();
}
