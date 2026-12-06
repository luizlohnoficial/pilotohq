import type { NetworkEntry } from '../drivers/driver.js';

/**
 * Causa provável (AGT-1502): olha o registro de rede antes da falha e aponta a requisição suspeita.
 * Determinístico e sem IA: erro do servidor > requisição sem resposta > erro do cliente > lentidão.
 * Inspirado na análise de causa do DragonCrawl, que leva de horas para minutos.
 */
export interface Cause {
  resumo: string;
  requisicao?: NetworkEntry;
  candidatas: NetworkEntry[];
}

export function probableCause(log: NetworkEntry[] | undefined, failureAt: number, opts: { janelaMs?: number; lentoMs?: number } = {}): Cause {
  if (!log) return { resumo: 'Sem registro de rede para esta plataforma (no mobile, ative networkLogs do BrowserStack com dados mascarados).', candidatas: [] };
  const janela = opts.janelaMs ?? 15_000, lento = opts.lentoMs ?? 3000;
  const recent = log.filter((e) => e.at <= failureAt + 500 && e.at >= failureAt - janela);
  const rank = (e: NetworkEntry) => (e.status >= 500 ? 0 : e.status === 0 ? 1 : e.status >= 400 ? 2 : e.ms >= lento ? 3 : 9);
  const cand = recent.filter((e) => rank(e) < 9).sort((a, b) => rank(a) - rank(b) || b.at - a.at);
  if (!cand.length) return { resumo: `Nenhuma requisição com erro ou lenta ${janela > 60_000 ? 'durante a execução' : `nos ${Math.round(janela / 1000)} s antes da falha`}: a causa provável está no próprio app (tela ou regra de negócio).`, candidatas: [] };
  const e = cand[0];
  const quando = Math.max(0, (failureAt - e.at) / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  const oque = e.status >= 400 ? `respondeu ${e.status}` : e.status === 0 ? `ficou sem resposta (${e.erro ?? 'falhou'})` : `demorou ${(e.ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`;
  return {
    resumo: `Causa provável: ${e.method} ${e.path} ${oque}, ${quando} s antes da falha${e.injetada ? ' (falha injetada pelo teste de caos)' : ''}.`,
    requisicao: e,
    candidatas: cand.slice(0, 5),
  };
}
