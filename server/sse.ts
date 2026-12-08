import type { Response } from 'express';

interface SseClient {
  id: string;
  mineId: string;
  res: Response;
  heartbeat: ReturnType<typeof setInterval>;
}

const clients = new Map<string, SseClient>();

export function registerSseClient(clientId: string, mineId: string, res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Initial connected frame
  res.write(
    `event: connected\ndata: ${JSON.stringify({
      clientId,
      mineId,
      connectedAt: new Date().toISOString(),
    })}\n\n`
  );

  const heartbeat = setInterval(() => {
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    } catch {
      removeSseClient(clientId);
    }
  }, 20_000);

  clients.set(clientId, { id: clientId, mineId, res, heartbeat });
}

export function removeSseClient(clientId: string): void {
  const client = clients.get(clientId);
  if (!client) return;
  clearInterval(client.heartbeat);
  clients.delete(clientId);
  try {
    client.res.end();
  } catch {
    // ignore already closed socket
  }
}

export function broadcastMineTelemetry(
  mineId: string,
  eventType: 'telemetry' | 'device_status' | 'ir_detection' | 'trip_completed',
  payload: Record<string, unknown>
): void {
  const frame = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const [id, client] of clients.entries()) {
    if (client.mineId !== mineId && client.mineId !== '*') continue;
    try {
      client.res.write(frame);
    } catch {
      removeSseClient(id);
    }
  }
}

export function getActiveSseClientCount(mineId?: string): number {
  if (!mineId) return clients.size;
  let count = 0;
  for (const client of clients.values()) {
    if (client.mineId === mineId || client.mineId === '*') count += 1;
  }
  return count;
}
