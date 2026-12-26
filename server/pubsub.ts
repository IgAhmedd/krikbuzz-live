import { EventEmitter } from 'node:events';
import net from 'node:net';
import crypto from 'node:crypto';

export type PubSubMessage = {
  originId: string;
  channel: string;
  payload: string;
};

type Listener = (payload: string) => void;

/**
 * Lightweight Pub/Sub hub with zero-dependency Redis RESP support when REDIS_URL is set,
 * enabling horizontal scaling of the WebSocket hub across multiple server instances (G1).
 * Automatically falls back to in-process EventEmitter on single-instance deployments.
 */
export class PubSubHub {
  private readonly instanceId = crypto.randomUUID();
  private readonly emitter = new EventEmitter();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly redisUrl = this.readOptionalRedisUrl();
  private pubSocket: net.Socket | null = null;
  private subSocket: net.Socket | null = null;
  private redisConnected = false;
  private mode: 'redis' | 'memory' = 'memory';

  constructor() {
    this.emitter.setMaxListeners(500);
    if (this.redisUrl) {
      this.connectRedis(this.redisUrl);
    }
  }

  private readOptionalRedisUrl(): string {
    const raw = process.env.REDIS_URL?.trim();
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'redis:' || parsed.protocol === 'rediss:') {
        return raw;
      }
    } catch {
      // Ignore malformed or placeholder REDIS_URL and stay in memory mode
    }
    return '';
  }

  public getMode(): 'redis' | 'memory' {
    return this.mode;
  }

  public getInstanceId(): string {
    return this.instanceId;
  }

  public subscribe(channel: string, listener: Listener): () => void {
    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
      if (this.subSocket && this.redisConnected) {
        this.writeResp(this.subSocket, ['SUBSCRIBE', channel]);
      }
    }
    set.add(listener);
    const wrapped = (raw: string) => listener(raw);
    this.emitter.on(channel, wrapped);

    return () => {
      this.emitter.off(channel, wrapped);
      set?.delete(listener);
      if (set && set.size === 0) {
        this.listeners.delete(channel);
        if (this.subSocket && this.redisConnected) {
          this.writeResp(this.subSocket, ['UNSUBSCRIBE', channel]);
        }
      }
    };
  }

  public publish(channel: string, data: unknown): void {
    const serialized = JSON.stringify(data);
    // Always deliver locally immediately for lowest latency (< 2ms fan-out)
    this.emitter.emit(channel, serialized);

    // If Redis is connected, fan out to peer instances (tagged with originId to avoid loops)
    if (this.pubSocket && this.redisConnected) {
      const envelope: PubSubMessage = {
        originId: this.instanceId,
        channel,
        payload: serialized,
      };
      this.writeResp(this.pubSocket, ['PUBLISH', channel, JSON.stringify(envelope)]);
    }
  }

  private writeResp(socket: net.Socket, args: string[]): void {
    if (socket.destroyed) return;
    let cmd = `*${args.length}\r\n`;
    for (const arg of args) {
      const buf = Buffer.from(arg, 'utf8');
      cmd += `$${buf.length}\r\n${arg}\r\n`;
    }
    socket.write(cmd);
  }

  private connectRedis(rawUrl: string): void {
    try {
      const parsed = new URL(rawUrl);
      const port = Number(parsed.port || 6379);
      const host = parsed.hostname || '127.0.0.1';
      const password = parsed.password ? decodeURIComponent(parsed.password) : '';

      const pub = net.createConnection({ host, port });
      const sub = net.createConnection({ host, port });

      const onError = () => {
        this.redisConnected = false;
        this.mode = 'memory';
      };

      pub.on('error', onError);
      sub.on('error', onError);

      pub.on('connect', () => {
        if (password) this.writeResp(pub, ['AUTH', password]);
        this.redisConnected = true;
        this.mode = 'redis';
      });

      sub.on('connect', () => {
        if (password) this.writeResp(sub, ['AUTH', password]);
        for (const channel of this.listeners.keys()) {
          this.writeResp(sub, ['SUBSCRIBE', channel]);
        }
      });

      let buffer = '';
      sub.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        // Minimal RESP message extractor for SUBSCRIBE message frames
        const lines = buffer.split('\r\n');
        buffer = lines.pop() ?? '';
        for (let i = 0; i < lines.length; i++) {
          if (lines[i] === 'message' && lines[i + 2] && lines[i + 4]) {
            const channel = lines[i + 2];
            const raw = lines[i + 4];
            i += 4;
            try {
              const envelope = JSON.parse(raw) as PubSubMessage;
              if (envelope.originId !== this.instanceId && envelope.payload) {
                this.emitter.emit(channel, envelope.payload);
              }
            } catch {
              // Ignore malformed external frames
            }
          }
        }
      });

      this.pubSocket = pub;
      this.subSocket = sub;
    } catch {
      this.mode = 'memory';
    }
  }
}

export const pubsub = new PubSubHub();
