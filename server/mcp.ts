import { check, Problem } from '../kit/commands.ts';
import { type Agent, TOOLS } from './agent.ts';
import { Busy } from './physics.ts';
import { Refused } from './ranked.ts';

/** Newest first. The first has no handshake; the others start with `initialize`. */
const MODERN = '2026-07-28', LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const INFO = { name: 'servo-sumo', title: 'Servo Sumo', version: '2.0.0' }, CAPABILITIES = { tools: {} };
const INSTRUCTIONS = 'Servo Sumo: build a robot from parts, train it, and fight other robots online. Start with the guide tool. Usual order: build, train, training, practice, fight. Training runs on your user\'s computer: pass on the link that train gives you. Ask your user before the first ranked fight: names, designs and brains become public.';
const LIST = TOOLS.map(c => ({
  name: c.name, description: c.about, inputSchema: { type: 'object', properties: c.args, ...(c.needs && { required: c.needs }), additionalProperties: false },
  annotations: { readOnlyHint: c.kind === 'reads', ...(c.kind !== 'reads' && { destructiveHint: c.kind === 'removes' }), openWorldHint: false },
}));

interface Message { jsonrpc?: string; id?: string | number | null; method?: string; params?: { name?: string; arguments?: unknown; protocolVersion?: string; _meta?: Record<string, unknown> } }
class RpcError extends Error { constructor(public code: number, message: string, public status = 200, public data?: unknown) { super(message); } }
const VERSION = 'io.modelcontextprotocol/protocolVersion';

/** Names that are not plain ASCII come encoded. */
const plain = (v: string | null) => { const b = v?.match(/^=\?base64\?(.*)\?=$/)?.[1]; return b === undefined ? v : Buffer.from(b, 'base64').toString(); };
function headers(h: Headers, m: Message) {
  const given = h.get('mcp-protocol-version'), body = m.params?._meta?.[VERSION], version = body ?? given;
  if (version != null && version !== MODERN && !LEGACY.includes(version as string)) throw new RpcError(-32022, 'Unsupported protocol version', 400, { supported: [MODERN, ...LEGACY], requested: version });
  if (version !== MODERN) return false;
  // What a proxy reads in the headers must be what happens.
  const want: [string, unknown][] = [['MCP-Protocol-Version', body], ['Mcp-Method', m.method], ...(m.method === 'tools/call' ? [['Mcp-Name', m.params?.name] as [string, unknown]] : [])];
  for (const [k, v] of want) if (plain(h.get(k)) !== v) throw new RpcError(-32020, `Header mismatch: ${k} is ${JSON.stringify(h.get(k))}, the body says ${JSON.stringify(v)}`, 400);
  return true;
}

async function result(agent: Agent, m: Message, modern: boolean): Promise<object> {
  const p = m.params, done = (r: object) => (modern || m.method === 'server/discover' ? { resultType: 'complete', ...r, _meta: { 'io.modelcontextprotocol/serverInfo': INFO } } : r), cache = modern ? { ttlMs: 3_600_000, cacheScope: 'public' } : {};
  switch (m.method) {
    case 'server/discover': return done({ supportedVersions: [MODERN], capabilities: CAPABILITIES, instructions: INSTRUCTIONS, ttlMs: 3_600_000, cacheScope: 'public' });
    case 'initialize': return { protocolVersion: LEGACY.includes(p?.protocolVersion as string) ? p!.protocolVersion : LEGACY[0], capabilities: CAPABILITIES, serverInfo: INFO, instructions: INSTRUCTIONS };
    case 'ping': return {};
    case 'tools/list': return done({ tools: LIST, ...cache });
    case 'tools/call': {
      const c = TOOLS.find(x => x.name === p?.name);
      if (!c) throw new RpcError(-32602, `Unknown tool: ${p?.name}`);
      const say = (v: unknown, isError = false) => done({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }], isError });
      try { return say(await c.run(agent, check(c, p?.arguments))); } catch (e) {
        if (e instanceof Problem || e instanceof Refused || e instanceof Busy) return say(e.message, true);
        console.error('tool failed', c.name, e);
        return say('Something went wrong on the server.', true);
      }
    }
  }
  throw new RpcError(-32601, `Method not found: ${m.method}`, modern ? 404 : 200);
}

/** One message to /mcp. There are no sessions and no streams: each request is answered with JSON and forgotten. */
export async function answer(agent: Agent, h: Headers, text: string): Promise<Response> {
  let m: Message;
  const reply = (v: object, status = 200) => Response.json({ jsonrpc: '2.0', ...v }, { status, headers: { 'cache-control': 'no-store' } });
  try { m = JSON.parse(text); } catch { return reply({ id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return reply({ id: null, error: { code: -32600, message: 'Send one JSON-RPC message.' } }, 400);
  // A notification, or an answer to something never asked.
  if (m.id === undefined || m.id === null || typeof m.method !== 'string') return new Response(null, { status: 202 });
  try { return reply({ id: m.id, result: await result(agent, m, headers(h, m)) }); } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    return reply({ id: m.id, error: { code: e.code, message: e.message, ...(e.data !== undefined && { data: e.data }) } }, e.status);
  }
}
