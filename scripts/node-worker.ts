import { parentPort } from 'node:worker_threads';
import { serve } from '../src/workers/protocol.ts';
const handle = serve(r => parentPort!.postMessage(r));
parentPort!.on('message', r => void handle(r));
