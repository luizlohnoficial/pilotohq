import { createHash } from 'node:crypto';
import type { FaultRule } from '../drivers/driver.js';
import type { Finding, RunResult } from '../core/types.js';
import { AgentError } from '../core/types.js';
import { describeSnapshot } from '../perception/recognizer.js';
import { runObjective, type ObjectiveOptions } from './objective.js';
import { ERROR_TEXT } from './explorer.js';
import { probableCause } from './rca.js';
import type { Session } from './session.js';

/**
 * Teste de caos (AGT-1501), na linha do DragonCrawl + uHavoc da Uber: o mesmo objetivo roda uma vez
 * sem falha (referência) e uma vez para cada falha injetada. O veredito diz se o app aguentou:
 * concluiu mesmo assim, ou mostrou uma mensagem clara; frágil é tela em branco, travar carregando,
 * erro de JavaScript ou sair do app.
 * Web: falhas injetadas no navegador, só nas requisições do teste. Mobile: exige apoio do backend de
 * homologação (cabeçalho de teste) ou proxy, ainda não disponível.
 */

export interface ChaosCase {
  falha: FaultRule;
  runId: string;
  status: RunResult['status'];
  veredito: 'resiliente' | 'fragil' | 'inconclusivo';
  detalhe: string;
  causaProvavel: string;
}

export interface ChaosReport {
  id: string;
  at: number;
  objetivo: string;
  referencia: { runId: string; status: RunResult['status'] };
  casos: ChaosCase[];
  resumo: string;
}

const FRIENDLY = /tente novamente|indispon[ií]vel|n[aã]o foi poss[ií]vel|algo deu errado|sem conex[aã]o|instabilidade|falha ao carregar|erro ao/i;

export async function runChaos(s: Session, objective: string, faults: FaultRule[], opts: ObjectiveOptions = {}): Promise<ChaosReport> {
  const d = s.d.driver;
  if (!d.injectFaults || !d.clearFaults) throw new AgentError('CAOS', 'Injeção de falhas disponível hoje para alvos web. No app, precisa de apoio do backend de homologação.');
  if (!faults.length) throw new AgentError('CAOS', 'Informe ao menos uma falha, ex.: /api/investimentos=erro500');

  // Referência sem falha: se ela já falha, o teste de caos não diz nada
  await d.clearFaults();
  d.drainEvents();
  const ref = await runObjective(s, objective, opts);
  const report: ChaosReport = { id: '', at: Date.now(), objetivo: objective, referencia: { runId: ref.runId, status: ref.status }, casos: [], resumo: '' };

  for (const f of faults) {
    await d.injectFaults([f]);
    d.drainEvents();
    const r = await runObjective(s, objective, opts);
    const events = d.drainEvents();
    const snap = await s.observe(undefined, 3000);
    await d.clearFaults();
    const texts = snap.elements.map((e) => e.label).join(' | ');
    const jsError = events.find((e) => e.kind === 'console' && /pageerror|Uncaught|TypeError|ReferenceError/i.test(e.detail));
    let veredito: ChaosCase['veredito'];
    let detalhe: string;
    if (ref.status !== 'passou') { veredito = 'inconclusivo'; detalhe = 'a execução de referência, sem falha, já não passou'; }
    else if (r.status === 'passou') { veredito = 'resiliente'; detalhe = 'concluiu o objetivo mesmo com a falha'; }
    else if (snap.elements.length === 0) { veredito = 'fragil'; detalhe = 'tela em branco depois da falha'; }
    else if (jsError) { veredito = 'fragil'; detalhe = `erro de JavaScript: ${jsError.detail.slice(0, 160)}`; }
    else if (snap.elements.some((e) => e.role === 'progressbar') && !snap.elements.some((e) => e.clickable)) { veredito = 'fragil'; detalhe = 'ficou carregando sem saída'; }
    else if (FRIENDLY.test(texts) || ERROR_TEXT.test(texts)) { veredito = 'resiliente'; detalhe = 'mostrou mensagem de erro e deixou o usuário seguir'; }
    else { veredito = 'fragil'; detalhe = `não concluiu e não explicou o problema (última tela: ${snap.title || 'sem título'})`; }
    const causa = probableCause(d.networkLog?.(), r.endedAt, { janelaMs: r.endedAt - r.startedAt + 1000 });
    report.casos.push({ falha: f, runId: r.runId, status: r.status, veredito, detalhe, causaProvavel: causa.resumo });
    if (veredito === 'fragil') {
      const signature = createHash('sha1').update(`resiliencia|${objective}|${f.url}|${f.tipo}`).digest('hex').slice(0, 16);
      const finding: Finding & { status: string; at: number; runId: string; tela: string; causaProvavel: string } = {
        id: signature, kind: 'resiliencia', screenId: null, signature, occurrences: 1, steps: [],
        detail: `Com ${f.url} ${f.tipo === 'erro' ? `respondendo ${f.status ?? 500}` : f.tipo === 'timeout' ? 'sem resposta' : `lento (${f.atrasoMs} ms)`}: ${detalhe}`,
        status: 'aberta', at: Date.now(), runId: r.runId, tela: describeSnapshot(snap), causaProvavel: causa.resumo,
      };
      const cur = await s.d.db.get<Finding>('findings', signature);
      await s.d.db.put('findings', signature, cur ? { ...cur, occurrences: cur.occurrences + 1 } : finding);
    }
  }
  const frageis = report.casos.filter((c) => c.veredito === 'fragil').length;
  report.resumo = `${report.casos.length} falhas injetadas: ${report.casos.length - frageis} com o app resiliente, ${frageis} frágil(eis).`;
  report.id = `${report.at}-${createHash('sha1').update(objective).digest('hex').slice(0, 6)}`;
  await s.d.db.put('chaos', report.id, report);
  s.events.emit('evento', { tipo: 'caos.finalizado', id: report.id, resumo: report.resumo });
  return report;
}
