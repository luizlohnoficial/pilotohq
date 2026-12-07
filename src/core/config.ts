import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import YAML from 'yaml';
import type { AiTask, Budget, ModelPrice, RouteStep } from '../ai/gateway.js';
import type { DeviceRate } from '../costs/ledger.js';
import type { AllowedFlow } from '../safety/policy.js';
import type { AppiumOptions } from '../drivers/appium.js';
import type { PlaywrightOptions } from '../drivers/playwright.js';

/** Configuração do agente (agente.yaml). Segredos vêm de variáveis de ambiente ou do Key Vault (AGT-1102). */

export interface TargetConfig {
  tipo: 'appium' | 'playwright';
  appium?: AppiumOptions;
  playwright?: PlaywrightOptions;
}

export interface JourneyRule {
  /** Identificador estável (não muda quando a jornada é renomeada). */
  id?: string;
  nome: string;
  descricao?: string;
  criticidade?: 'alta' | 'media' | 'baixa';
  dono?: string;
  /** Regra: expressão sobre o id ou o nome da tela (ex.: "pix|pagamento|boleto"). */
  telas?: string;
  /** Telas escolhidas a dedo; valem antes da regra. */
  telasFixas?: string[];
  /** Objetivos de teste em português que exercitam a jornada ("Executar jornada" roda todos). */
  objetivos?: string[];
  /**
   * Roda as etapas em ordem como um pedido só (para quando uma etapa depende da anterior).
   * Fica implícito quando há etapas de espera ("Aguardar até 22:00", "Aguardar processamento: …").
   */
  encadeada?: boolean;
}

export interface UserToken {
  token: string;
  nome: string;
  perfil: 'leitor' | 'qa' | 'admin';
}

export interface AgentConfig {
  banco: string;
  /** Pasta das evidências (capturas) e dos specs gerados. Padrão: a pasta do banco local, ou .agente/arquivos com PostgreSQL. */
  arquivos?: string;
  /** Chave que cifra os segredos guardados no banco. Prefira kv://cofre/segredo ou a variável AGENTE_CHAVE. */
  chaveCriptografia?: string;
  build?: string;
  integracoes?: { browserstack?: import('./settings.js').BrowserStackIntegration };
  /** Repositório do app Flutter para o mapeamento pelo código (E17). */
  codigo?: import('../code/repo.js').CodeRepoConfig;
  /** Pasta onde o agente guarda checkouts e arquivos temporários. */
  pastaTrabalho?: string;
  alvos: Record<string, TargetConfig>;
  ia: {
    anthropic?: { baseUrl: string; apiKey: string; authHeader?: 'x-api-key' | 'api-key' | 'bearer' };
    local?: { baseUrl: string; modelo: string; apiKey?: string };
    rotas?: Partial<Record<AiTask, RouteStep[]>>;
    precos?: Record<string, ModelPrice>;
    teto: Budget;
    desligada?: boolean;
    /** economico: mapa e regras primeiro, IA só no desvio. ia_total: a IA decide cada passo (estilo DragonCrawl). */
    modoPadrao?: 'economico' | 'ia_total';
    /** Teto de IA por execução no modo IA total (US$). */
    tetoPorExecucaoUsd?: number;
    /** Permite mandar capturas de tela TARJADAS à IA (verificação visual). Padrão: não. */
    permitirImagens?: boolean;
  };
  seguranca: {
    fluxosLiberados: AllowedFlow[];
    appsPermitidos?: string[];
    marcasProducao?: string[];
    /** Ampliam o bloqueio padrão (nunca o reduzem), ex.: "resgatar tudo|encerrar plano". */
    acoesBloqueadasExtras?: string;
  };
  otp?: { tipo: 'http' | 'redis' | 'comando'; url?: string; chave?: string; comando?: string; args?: string[] };
  /** Dados da massa de teste. Os valores também entram no mascaramento. */
  massa: Record<string, string>;
  jornadas: JourneyRule[];
  custos: { devices: Record<string, DeviceRate>; orcamentoMensalUsd?: number; cambio?: number };
  painel: { porta: number; usuarios: UserToken[] };
  azureBoards?: { organizacao: string; projeto: string; pat: string; areaPath?: string; tipo?: string };
  teams?: { webhook: string };
  limites: { passosMapeamento: number; minutosExploracao: number; passoLentoMs: number; leituraEstavelMs?: number; retencaoAuditoriaDias?: number; retencaoEvidenciasDias?: number; fuso?: string; feriados?: string[] };
}

export const DEFAULT_CONFIG: AgentConfig = {
  banco: '.agente/dados',
  alvos: {},
  ia: { teto: { dailyUsd: 5, monthlyUsd: 100 } },
  seguranca: { fluxosLiberados: [] },
  massa: {},
  jornadas: [
    { nome: 'Acesso e conta', telas: 'login|cpf|senha|otp|c[oó]digo|verifica|boas|bem.vindo|acess|biometria|in[ií]cio|home|ol[aá]|perfil' },
    { nome: 'Pix e pagamentos', telas: 'pix|pagar|pagamento|boleto|transfer|comprovante|quanto voc' },
    { nome: 'Cartões', telas: 'cart|fatura' },
    { nome: 'Investimentos', telas: 'invest|aplica|resgat' },
    { nome: 'Empréstimos e crédito', telas: 'emprest|credito|crédito' },
    { nome: 'Extrato', telas: 'extrato|lan[cç]amento' },
  ],
  custos: {
    devices: {
      'bs-android': { monthlyPerParallel: 199, parallels: 1, usableMinutesPerParallel: 22 * 8 * 60 * 0.6 },
      'bs-ios': { monthlyPerParallel: 199, parallels: 1, usableMinutesPerParallel: 22 * 8 * 60 * 0.6 },
      'bs-web': { monthlyPerParallel: 129, parallels: 1, usableMinutesPerParallel: 22 * 8 * 60 * 0.6 },
      'local-android': { perMinute: 0.002 },
      'local-ios': { perMinute: 0.004 },
      'local-web': { perMinute: 0.0005 },
    },
    cambio: 5.55,
  },
  painel: { porta: 8787, usuarios: [] },
  limites: { passosMapeamento: 400, minutosExploracao: 20, passoLentoMs: 4000 },
};

const kvCache = new Map<string, string>();

/** ${VAR} → variável de ambiente; kv://cofre/segredo → Azure Key Vault via az CLI. */
export function resolveSecret(v: string): string {
  return v
    .replace(/\$\{(\w+)\}/g, (_, name) => process.env[name] ?? '')
    .replace(/^kv:\/\/([\w-]+)\/([\w-]+)$/, (_, vault, secret) => {
      const k = `${vault}/${secret}`;
      if (!kvCache.has(k)) {
        try {
          kvCache.set(k, execFileSync('az', ['keyvault', 'secret', 'show', '--vault-name', vault, '--name', secret, '--query', 'value', '-o', 'tsv'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim());
        } catch {
          throw new Error(`Não consegui ler o segredo ${k} do Azure Key Vault. Faça login com "az login" ou troque por uma variável de ambiente.`);
        }
      }
      return kvCache.get(k)!;
    });
}

export function resolveDeep<T>(x: T): T {
  if (typeof x === 'string') return resolveSecret(x) as T;
  if (Array.isArray(x)) return x.map(resolveDeep) as T;
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, resolveDeep(v)])) as T;
  return x;
}

function deepMerge<T>(base: T, over: Partial<T>): T {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return (over ?? base) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) {
    const b = (base as Record<string, unknown>)[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) && v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(b, v as Partial<typeof b>) : v;
  }
  return out as T;
}

/**
 * Pasta dos arquivos do agente (evidências e specs). Com banco em pasta local, fica junto dele, como sempre foi.
 * Com PostgreSQL, nunca deriva da URL: ela traz usuário e senha, que virariam nome de pasta no disco.
 */
export function pastaArquivos(cfg: Pick<AgentConfig, 'banco' | 'arquivos'>): string {
  if (cfg.arquivos) return cfg.arquivos;
  if (!cfg.banco || cfg.banco === 'memory' || /^[a-z][a-z0-9+.-]*:\/\//i.test(cfg.banco)) return '.agente/arquivos';
  return cfg.banco;
}

export function loadConfig(path?: string, overrides: Partial<AgentConfig> = {}): AgentConfig {
  let fromFile: Partial<AgentConfig> = {};
  const file = path ?? process.env.AGENTE_CONFIG ?? 'agente.yaml';
  if (existsSync(file)) fromFile = (YAML.parse(readFileSync(file, 'utf8')) as Partial<AgentConfig>) ?? {};
  return resolveDeep(deepMerge(deepMerge(DEFAULT_CONFIG, fromFile), overrides));
}

/** Jornada de uma tela: telas fixas primeiro, depois a regra, na ordem cadastrada. */
export function journeyFor(cfg: AgentConfig, screenId: string, name: string): string | undefined {
  for (const j of cfg.jornadas) if (j.telasFixas?.includes(screenId)) return j.nome;
  for (const j of cfg.jornadas) {
    if (!j.telas) continue;
    try { if (new RegExp(j.telas, 'i').test(`${screenId} ${name}`)) return j.nome; } catch { /* regra inválida é barrada na validação */ }
  }
  return undefined;
}
