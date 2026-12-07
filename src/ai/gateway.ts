import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../core/db.js';
import { AgentError, type Platform } from '../core/types.js';
import type { Ledger } from '../costs/ledger.js';
import { Lru, metrics } from '../core/metrics.js';
import { findPii, mask } from './mask.js';

/**
 * Gateway de IA (AGT-401 a AGT-407).
 * - Roteia cada tarefa por uma escada de modelos (local → Haiku → Sonnet → Opus);
 * - Mascara tudo antes de enviar e recusa se sobrar dado pessoal;
 * - Cacheia respostas e usa prompt caching no prefixo fixo;
 * - Para quando o teto de gasto é atingido (circuit breaker);
 * - Registra custo, tokens e prompt mascarado para auditoria.
 */

export type AiTask = 'nomear_tela' | 'reconhecer_tela' | 'decidir_acao' | 'planejar' | 'explorar' | 'asserir' | 'conduzir' | 'verificar_visual';

export interface CompletionRequest {
  model: string;
  system: string;
  prompt: string;
  maxTokens: number;
  /** PNG já tarjado (só com ia.permitirImagens). */
  image?: Buffer;
}

export interface CompletionResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens?: number;
}

export interface Provider {
  name: string;
  complete(req: CompletionRequest): Promise<CompletionResponse>;
}

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite?: number;
}

/** US$ por milhão de tokens. Ajustáveis em config. */
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

export interface RouteStep {
  provider: string;
  model: string;
}

export const DEFAULT_ROUTES: Record<AiTask, RouteStep[]> = {
  nomear_tela: [{ provider: 'local', model: 'local' }, { provider: 'anthropic', model: 'claude-haiku-5-5' }],
  reconhecer_tela: [{ provider: 'local', model: 'local' }, { provider: 'anthropic', model: 'claude-haiku-5-5' }],
  decidir_acao: [{ provider: 'anthropic', model: 'claude-haiku-5-5' }, { provider: 'anthropic', model: 'claude-sonnet-5-5' }],
  planejar: [{ provider: 'anthropic', model: 'claude-haiku-5-5' }, { provider: 'anthropic', model: 'claude-sonnet-5-5' }],
  explorar: [{ provider: 'anthropic', model: 'claude-sonnet-5-5' }],
  asserir: [{ provider: 'anthropic', model: 'claude-haiku-5-5' }],
  // Modo IA total: um modelo forte decide cada passo (como o DragonCrawl com GPT-4o)
  conduzir: [{ provider: 'anthropic', model: 'claude-sonnet-5-5' }, { provider: 'anthropic', model: 'claude-opus-5-5' }],
  // AGT-1503: pergunta de sim ou não sobre a captura TARJADA
  verificar_visual: [{ provider: 'anthropic', model: 'claude-haiku-5-5' }, { provider: 'anthropic', model: 'claude-sonnet-5-5' }],
};

export interface Budget {
  dailyUsd: number;
  monthlyUsd: number;
}

export interface AskOptions {
  task: AiTask;
  system: string;
  prompt: string;
  maxTokens?: number;
  runId?: string;
  journey?: string;
  platform?: Platform;
  /** Valida a resposta; se falhar, sobe para o próximo modelo da escada. */
  validate?: (text: string) => boolean;
  knownValues?: string[];
  /** Captura PNG já tarjada pelo chamador. Recusada se a política não permitir imagens. */
  image?: Buffer;
}

export interface AskResult {
  text: string;
  model: string;
  tier: string;
  costUsd: number;
  cached: boolean;
}

export function tierOf(model: string): string {
  if (/haiku/.test(model)) return 'haiku';
  if (/sonnet/.test(model)) return 'sonnet';
  if (/opus/.test(model)) return 'opus';
  return 'local';
}

/** O preço mais alto da tabela: o teto de gasto nunca conta como grátis um modelo de nuvem sem preço cadastrado. */
function precoConservador(prices: Record<string, ModelPrice>): ModelPrice {
  return Object.values({ ...DEFAULT_PRICES, ...prices }).reduce((a, b) => (b.output > a.output ? b : a));
}

export function priceOf(model: string, r: CompletionResponse, prices = DEFAULT_PRICES, opts: { nuvem?: boolean } = {}): number {
  const p = prices[model] ?? (opts.nuvem ? precoConservador(prices) : undefined);
  if (!p) return 0; // modelo local
  const fresh = Math.max(0, r.inputTokens);
  return (fresh * p.input + r.outputTokens * p.output + r.cachedInputTokens * p.cacheRead + (r.cacheWriteTokens ?? 0) * (p.cacheWrite ?? p.input)) / 1e6;
}

export class BudgetExceeded extends AgentError {
  constructor(msg: string) { super('BUDGET', msg); }
}

export class AiGateway {
  private openUntil = 0;
  private mem = new Lru<{ text: string; model: string; at: number }>(2000);
  /** Política de dados: imagens só saem se permitido (e sempre tarjadas). */
  allowImages = false;
  constructor(
    private db: Db,
    private ledger: Ledger,
    private providers: Record<string, Provider>,
    private routes: Record<AiTask, RouteStep[]> = DEFAULT_ROUTES,
    private budget: Budget = { dailyUsd: 5, monthlyUsd: 100 },
    prices: Record<string, ModelPrice> = {},
    private cacheTtlMs = 30 * 86_400_000,
  ) { this.prices = { ...DEFAULT_PRICES, ...prices }; }

  /** Preços da configuração somam aos padrão: cadastrar um modelo não zera o preço dos outros. */
  private prices: Record<string, ModelPrice>;
  private semPreco = new Set<string>();

  setBudget(b: Budget) { this.budget = b; this.openUntil = 0; }
  setRoutes(r: Record<AiTask, RouteStep[]>) { this.routes = r; }
  get circuitOpen() { return Date.now() < this.openUntil; }

  private async checkBudget() {
    if (this.circuitOpen) throw new BudgetExceeded('Teto de gasto de IA atingido; seguindo só com mapa e regras.');
    const now = new Date();
    const startDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const day = await this.ledger.spent('ia', startDay);
    const month = await this.ledger.spent('ia', startMonth);
    if (day >= this.budget.dailyUsd || month >= this.budget.monthlyUsd) {
      // abre o circuito até o próximo dia
      this.openUntil = startDay + 86_400_000;
      throw new BudgetExceeded(`Teto de IA atingido (dia US$ ${day.toFixed(4)} / mês US$ ${month.toFixed(4)}).`);
    }
  }

  async ask(o: AskOptions): Promise<AskResult> {
    const system = mask(o.system, { knownValues: o.knownValues }).text;
    const prompt = mask(o.prompt, { knownValues: o.knownValues }).text;
    const leak = findPii(system + '\n' + prompt);
    if (leak) throw new AgentError('PII', `Envio bloqueado: sobrou dado do tipo ${leak} após mascarar.`);

    if (o.image && !this.allowImages) throw new AgentError('IMAGEM', 'Envio de imagem desligado pela política de dados (Configurações › IA › permitir capturas tarjadas).');
    const imgHash = o.image ? createHash('sha256').update(o.image).digest('hex') : '';
    const key = createHash('sha256').update(`${o.task}\n${system}\n${prompt}\n${imgHash}`).digest('hex');
    // Cache em dois níveis: memória (instantâneo) e banco (sobrevive a reinício e é compartilhado)
    const memHit = this.mem.get(key);
    const hit = memHit ?? (await this.db.get<{ text: string; model: string; at: number }>('ai_cache', key));
    if (hit && Date.now() - hit.at < this.cacheTtlMs && (!o.validate || o.validate(hit.text))) {
      if (memHit) metrics.cacheIa.memoria++; else { metrics.cacheIa.banco++; this.mem.set(key, hit); }
      return { text: hit.text, model: hit.model, tier: 'cache', costUsd: 0, cached: true };
    }
    metrics.cacheIa.falta++;

    const chain = this.routes[o.task] ?? [];
    let lastErr: unknown = null;
    for (const step of chain) {
      const provider = this.providers[step.provider];
      if (!provider) continue;
      if (step.provider !== 'local') await this.checkBudget();
      let res: CompletionResponse;
      try {
        res = await provider.complete({ model: step.model, system, prompt, maxTokens: o.maxTokens ?? 400, image: o.image });
      } catch (e) {
        lastErr = e;
        continue;
      }
      const nuvem = step.provider !== 'local';
      if (nuvem && !this.prices[step.model] && !this.semPreco.has(step.model)) {
        this.semPreco.add(step.model);
        console.warn(`Modelo ${step.model} sem preço em ia.precos: o teto de gasto conta com o preço mais alto da tabela até você cadastrar o dele.`);
      }
      const costUsd = priceOf(step.model, res, this.prices, { nuvem });
      const tier = tierOf(step.model);
      await this.ledger.record({
        kind: 'ia', usd: costUsd, runId: o.runId, journey: o.journey, platform: o.platform, task: o.task,
        model: step.model, tier, inputTokens: res.inputTokens, outputTokens: res.outputTokens, cachedTokens: res.cachedInputTokens,
      });
      const auditId = randomUUID();
      await this.db.put('ai_audit', auditId, {
        id: auditId, at: Date.now(), runId: o.runId, task: o.task, model: step.model, system, prompt, response: res.text, costUsd,
      });
      const ok = !o.validate || o.validate(res.text);
      if (ok) {
        const entry = { key, text: res.text, model: step.model, at: Date.now() };
        this.mem.set(key, entry);
        await this.db.put('ai_cache', key, entry);
        return { text: res.text, model: step.model, tier, costUsd, cached: false };
      }
      lastErr = new AgentError('INVALID', `Resposta inválida de ${step.model}`);
    }
    throw lastErr instanceof Error ? lastErr : new AgentError('NO_PROVIDER', `Nenhum provedor respondeu à tarefa ${o.task}`);
  }

  /** Remove auditoria mais velha que a retenção (AGT-407: 90 dias). */
  async purgeAudit(days = 90): Promise<number> {
    const limit = Date.now() - days * 86_400_000;
    let n = 0;
    for (const a of await this.db.list<{ id: string; at: number }>('ai_audit')) {
      if (a.at < limit) { await this.db.delete('ai_audit', a.id); n++; }
    }
    return n;
  }
}

// ---------- Provedores ----------

export interface AnthropicConfig {
  baseUrl: string;
  apiKey: string;
  /** API da Anthropic usa x-api-key; Microsoft Foundry aceita api-key ou Bearer conforme o recurso. */
  authHeader?: 'x-api-key' | 'api-key' | 'bearer';
  timeoutMs?: number;
}

export class AnthropicProvider implements Provider {
  name = 'anthropic';
  constructor(private cfg: AnthropicConfig) {}
  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' };
    const auth = this.cfg.authHeader ?? 'x-api-key';
    if (auth === 'bearer') headers.authorization = `Bearer ${this.cfg.apiKey}`;
    else headers[auth] = this.cfg.apiKey;
    const r = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/v1/messages`, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 30_000),
      body: JSON.stringify({
        model: req.model,
        max_tokens: req.maxTokens,
        // Prefixo fixo com cache: as instruções do agente se repetem em toda chamada.
        system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: req.image ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: req.image.toString('base64') } }, { type: 'text', text: req.prompt }] : req.prompt }],
      }),
    });
    if (!r.ok) throw new AgentError('AI_HTTP', `Anthropic ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const j = (await r.json()) as {
      content: { type: string; text?: string }[];
      usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
    };
    return {
      text: j.content.filter((c) => c.type === 'text').map((c) => c.text).join(''),
      inputTokens: j.usage.input_tokens,
      outputTokens: j.usage.output_tokens,
      cachedInputTokens: j.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: j.usage.cache_creation_input_tokens ?? 0,
    };
  }
}

/** Modelo local na GPU (AGT-405): qualquer servidor compatível com a API de chat da OpenAI (Ollama, vLLM, LM Studio). */
export class OpenAiCompatProvider implements Provider {
  name = 'local';
  constructor(private baseUrl: string, private model: string, private apiKey?: string) {}
  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const r = await fetch(`${this.baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        model: this.model,
        max_tokens: req.maxTokens,
        temperature: 0,
        messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.image ? [{ type: 'image_url', image_url: { url: `data:image/png;base64,${req.image.toString('base64')}` } }, { type: 'text', text: req.prompt }] : req.prompt }],
      }),
    });
    if (!r.ok) throw new AgentError('LOCAL_HTTP', `Modelo local ${r.status}`);
    const j = (await r.json()) as { choices: { message: { content: string } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
    return { text: j.choices[0]?.message.content ?? '', inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: j.usage?.completion_tokens ?? 0, cachedInputTokens: 0 };
  }
}

/** Provedor de teste: responde com uma função. Usado nos testes e no modo --sem-ia. */
export class FunctionProvider implements Provider {
  calls: CompletionRequest[] = [];
  constructor(public name: string, private fn: (req: CompletionRequest) => string | Promise<string>) {}
  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    this.calls.push(req);
    const text = await this.fn(req);
    return { text, inputTokens: Math.ceil((req.system.length + req.prompt.length) / 4), outputTokens: Math.ceil(text.length / 4), cachedInputTokens: 0 };
  }
}

/** Extrai o primeiro objeto JSON de uma resposta de modelo. */
export function parseJson<T>(text: string): T | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]) as T; } catch { return null; }
}
