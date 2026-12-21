import { serve } from './protocol.ts';
const handle = serve(r => self.postMessage(r));
self.onmessage = e => void handle(e.data);
