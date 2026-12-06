import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Redis } from 'ioredis';
import { AgentError } from '../core/types.js';

/**
 * Provedor de OTP plugável (AGT-105, G4). Todos pedem o código "desde" o instante em que a tela
 * pediu o SMS, para nunca usar um código antigo.
 */
export interface OtpRequest {
  /** Telefone ou identificador da massa (nunca vai para log). */
  recipient: string;
  since: number;
  timeoutMs?: number;
}

export interface OtpProvider {
  name: string;
  getOtp(req: OtpRequest): Promise<string>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll(fn: () => Promise<string | null>, timeoutMs: number, every = 500): Promise<string> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(every);
  }
  throw new AgentError('OTP_TIMEOUT', 'OTP não chegou no tempo limite');
}

/** API ou serviço HTTP. Espera JSON {codigo|code|otp, enviadoEm|sentAt|ts}. */
export class HttpOtpProvider implements OtpProvider {
  name = 'http';
  constructor(private url: string, private headers: Record<string, string> = {}) {}
  async getOtp(req: OtpRequest) {
    return poll(async () => {
      const u = new URL(this.url);
      u.searchParams.set('destinatario', req.recipient);
      u.searchParams.set('desde', String(req.since));
      const r = await fetch(u, { headers: this.headers, signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (!r || !r.ok) return null;
      const j = (await r.json()) as Record<string, unknown>;
      const code = String(j.codigo ?? j.code ?? j.otp ?? '');
      const ts = Number(j.enviadoEm ?? j.sentAt ?? j.ts ?? 0);
      return code && (!ts || ts >= req.since) ? code : null;
    }, req.timeoutMs ?? 30_000);
  }
}

/** Redis: chave por destinatário com JSON {code, ts} ou lista de mensagens. */
export class RedisOtpProvider implements OtpProvider {
  name = 'redis';
  private client: Redis;
  constructor(url: string, private keyPattern = 'otp:{destinatario}') {
    this.client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
  }
  async getOtp(req: OtpRequest) {
    if (this.client.status === 'wait') await this.client.connect();
    const key = this.keyPattern.replace('{destinatario}', req.recipient);
    return poll(async () => {
      const type = await this.client.type(key);
      const raw = type === 'list' ? await this.client.lindex(key, 0) : type === 'string' ? await this.client.get(key) : null;
      if (!raw) return null;
      try {
        const j = JSON.parse(raw) as { code?: string; codigo?: string; ts?: number };
        const code = j.code ?? j.codigo;
        return code && (j.ts ?? 0) >= req.since ? code : null;
      } catch {
        const m = raw.match(/\b(\d{4,8})\b/);
        return m ? m[1] : null;
      }
    }, req.timeoutMs ?? 30_000, 300);
  }
  async close() { await this.client.quit().catch(() => {}); }
}

/** Comando externo (ex.: script que lê o SMS no gateway da operadora). Recebe destinatário e desde. */
export class CommandOtpProvider implements OtpProvider {
  name = 'comando';
  constructor(private cmd: string, private args: string[] = []) {}
  async getOtp(req: OtpRequest) {
    const run = promisify(execFile);
    return poll(async () => {
      const { stdout } = await run(this.cmd, [...this.args, req.recipient, String(req.since)], { timeout: 10_000 }).catch(() => ({ stdout: '' }));
      const m = stdout.match(/\b(\d{4,8})\b/);
      return m ? m[1] : null;
    }, req.timeoutMs ?? 30_000, 1000);
  }
}

export function createOtpProvider(cfg: { tipo: 'http' | 'redis' | 'comando'; url?: string; chave?: string; comando?: string; args?: string[]; headers?: Record<string, string> }): OtpProvider {
  switch (cfg.tipo) {
    case 'http': return new HttpOtpProvider(cfg.url!, cfg.headers);
    case 'redis': return new RedisOtpProvider(cfg.url!, cfg.chave);
    case 'comando': return new CommandOtpProvider(cfg.comando!, cfg.args);
  }
}
