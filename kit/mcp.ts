import { createInterface } from 'node:readline';
import { check, COMMANDS, Problem } from './commands.ts';
import type { Lab } from './lab.ts';

/** Newest first. The first has no handshake; the others start with `initialize`. */
const MODERN = '2026-07-28', LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const INFO = { name: 'servo-sumo', version: '1.0.0' }, CAPABILITIES = { tools: {} };
const INSTRUCTIONS = 'Servo Sumo: build a robot from parts, train it on this computer, and fight other robots online. Start with the guide tool. Usual order: build, train, training, practice, register, fight. Ask your user before you register or fight online: names, designs and brains become public.';
const TOOLS = COMMANDS.map(c => ({ name: c.name, description: c.about, inputSchema: { type: 'object', properties: c.args, ...(c.needs && { required: c.needs }), additionalProperties: false } }));

interface Message { id?: string | number; method?: string; params?: { name?: string; arguments?: unknown; protocolVersion?: string; _meta?: Record<string, unknown> } }
class RpcError extends Error { code: number; data?: unknown; constructor(code: number, message: string, data?: unknown) { super(message); this.code = code; this.data = data; } }

export async function answer(lab: Lab, m: Message): Promise<unknown> {
  const p = m.params, version = p?._meta?.['io.modelcontextprotocol/protocolVersion'];
  if (version !== undefined && version !== MODERN && !LEGACY.includes(version as string)) throw new RpcError(-32022, 'Unsupported protocol version', { supported: [MODERN], requested: version });
  // Older clients ignore the fields they don't know.
  const done = (r: object) => ({ resultType: 'complete', ...r, _meta: { 'io.modelcontextprotocol/serverInfo': INFO } }), cache = { ttlMs: 3_600_000, cacheScope: 'public' };
  switch (m.method) {
    case 'server/discover': return done({ supportedVersions: [MODERN], capabilities: CAPABILITIES, instructions: INSTRUCTIONS, ...cache });
    case 'initialize': return { protocolVersion: LEGACY.includes(p?.protocolVersion as string) ? p!.protocolVersion : LEGACY[0], capabilities: CAPABILITIES, serverInfo: INFO, instructions: INSTRUCTIONS };
    case 'ping': return {};
    case 'tools/list': return done({ tools: TOOLS, ...cache });
    case 'tools/call': {
      const c = COMMANDS.find(x => x.name === p?.name);
      if (!c) throw new RpcError(-32602, `Unknown tool: ${p?.name}`);
      const say = (v: unknown, isError = false) => done({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }], isError });
      try { return say(await c.run(lab, check(c, p?.arguments))); } catch (e) { if (!(e instanceof Problem)) console.error(e); return say((e as Error).message, true); }
    }
  }
  throw new RpcError(-32601, `Method not found: ${m.method}`);
}

/** MCP over standard input and output: one JSON message per line. */
export async function mcp(lab: Lab): Promise<void> {
  const send = (v: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...v })}\n`), quit = async () => { await lab.stop().catch(() => {}); process.exit(0); };
  process.on('SIGINT', quit); process.on('SIGTERM', quit);
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    let m: Message;
    try { m = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    if (m?.id === undefined || !m.method) continue; // A notification, or an answer to something never asked.
    const { id } = m;
    answer(lab, m).then(result => send({ id, result }), (e: Error) => send({ id, error: { code: e instanceof RpcError ? e.code : -32603, message: e.message, ...(e instanceof RpcError && e.data !== undefined && { data: e.data }) } }));
  }
  await quit();
}
