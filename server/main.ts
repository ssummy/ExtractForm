import { WebSocketServer } from 'ws';
import { GameServer } from './app';

/** Default port; the client connects to ws://localhost:8090. */
const DEFAULT_PORT = 8090;
const TICK_MS = 1000 / 60;

const port = Number(process.env['PORT'] ?? DEFAULT_PORT);
const game = new GameServer();
const wss = new WebSocketServer({ port });

wss.on('connection', (ws) => {
  ws.binaryType = 'nodebuffer';
  const id = game.connect({
    send: (data) => {
      if (ws.readyState === ws.OPEN) ws.send(data);
    },
  });
  ws.on('message', (data, isBinary) => {
    if (!isBinary || !(data instanceof Buffer)) return;
    game.receive(id, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  });
  ws.on('close', () => game.disconnect(id));
  ws.on('error', () => ws.terminate());
});

wss.on('listening', () => console.log(`Match server listening on ws://localhost:${port}`));

// Fixed 60 Hz loop. Schedules against an absolute clock so timer jitter does not accumulate,
// and skips frames rather than spiralling if the process stalls.
const MAX_CATCHUP = 5;
let next = performance.now() + TICK_MS;
setInterval(() => {
  let steps = 0;
  const now = performance.now();
  while (now >= next && steps < MAX_CATCHUP) {
    game.tick();
    next += TICK_MS;
    steps++;
  }
  if (now >= next) next = now + TICK_MS;
}, 4);
