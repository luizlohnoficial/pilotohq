import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentContext } from '../agent/factory.js';
import { crawl } from '../agent/crawler.js';
import { runObjective } from '../agent/objective.js';
import { explore } from '../agent/explorer.js';
import type { RunResult } from '../core/types.js';
import { pastaArquivos } from '../core/config.js';
import { playwrightSpec, webdriverioSpec } from '../codegen/specs.js';
import { checkBudgetAlerts } from '../integrations/azure.js';
import { slug } from '../map/store.js';
import { runChaos } from '../agent/chaos.js';
import { parseFaults } from '../drivers/driver.js';
import { runCodeMapping } from '../code/index.js';
import { parseEspera, quando, retomarEm } from '../agent/espera.js';

/** Fila de pedidos ao agente (AGT-907): um pedido por vez em cada alvo. */

export type RequestKind = 'executar' | 'explorar' | 'mapear' | 'exportar' | 'conferir_csv' | 'caos' | 'jornada' | 'codigo';

export interface AgentRequest {
  id: string;
  tipo: RequestKind;
  alvo: string;
  objetivo?: string;
  fluxo?: string;
  minutos?: number;
  modo?: 'economico' | 'ia_total';
  tetoUsd?: number;
  /** Teste de caos: "/api/x=erro500, /api/y=timeout, /api/z=lento3000" */
  falhas?: string;
  prioridade: number;
  status: 'Na fila' | 'Rodando' | 'Em espera' | 'Passou' | 'Falhou' | 'Interrompido' | 'Cancelado' | 'Erro';
  /** Jornada encadeada: etapas (objetivos e esperas) rodadas em ordem, com pausa entre elas. */
  jornada?: string;
  etapas?: string[];
  /** Próxima etapa a rodar (índice em etapas). */
  etapa?: number;
  historico?: { etapa: number; texto: string; status: string; runId?: string; mensagem?: string; em: number }[];
  /** Em espera: quando volta para a fila. Sem valor = espera manual (só volta com "Retomar"). */
  retomarEm?: number;
  /** Espera por condição: prazo final para o processamento acontecer. */
  prazoCondicao?: number;
  /** Pedido para pausar assim que a etapa atual terminar. */
  pausarApos?: boolean;
  motivoEspera?: string;
  /** Mapeamento pelo código: plataformas a conciliar. */
  plataformas?: import('../core/types.js').Platform[];
  autor: string;
  criadoEm: number;
  inicio?: number;
  fim?: number;
  runId?: string;
  mensagem?: string;
  arquivos?: string[];
}

const R = 'requests';

export class RequestQueue {
  private busy = new Set<string>();
  constructor(private ctx: AgentContext, private specsDir = join(pastaArquivos(ctx.config), 'specs')) {}

  async submit(r: Omit<AgentRequest, 'id' | 'status' | 'criadoEm' | 'prioridade'> & { prioridade?: number }): Promise<AgentRequest> {
    if (!this.ctx.config.alvos[r.alvo] && r.tipo !== 'exportar' && r.tipo !== 'codigo') throw new Error(`Alvo "${r.alvo}" não configurado`);
    const req: AgentRequest = { ...r, id: `EX-${Date.now().toString(36).toUpperCase()}${randomUUID().slice(0, 2).toUpperCase()}`, status: 'Na fila', criadoEm: Date.now(), prioridade: r.prioridade ?? 2 };
    await this.ctx.db.put(R, req.id, req);
    this.ctx.events.emit('evento', { tipo: 'pedido.na_fila', id: req.id });
    setImmediate(() => this.pump());
    return req;
  }

  async list(): Promise<AgentRequest[]> {
    return (await this.ctx.db.list<AgentRequest>(R)).sort((a, b) => b.criadoEm - a.criadoEm);
  }

  async cancel(id: string): Promise<AgentRequest> {
    const r = await this.ctx.db.get<AgentRequest>(R, id);
    if (!r) throw new Error('Pedido não encontrado');
    if (r.status !== 'Na fila' && r.status !== 'Em espera') throw new Error('Só pedidos na fila ou em espera podem ser cancelados');
    r.status = 'Cancelado';
    r.fim = Date.now();
    await this.ctx.db.put(R, id, r);
    this.ctx.events.emit('evento', { tipo: 'pedido.cancelado', id });
    return r;
  }

  /**
   * Coloca em espera. Na fila ou em espera: para já (até `ate`, ou até alguém retomar).
   * Rodando: termina a etapa atual e então pausa (só jornadas encadeadas têm onde pausar).
   */
  async hold(id: string, opts: { ate?: number; motivo?: string } = {}): Promise<AgentRequest> {
    const r = await this.ctx.db.get<AgentRequest>(R, id);
    if (!r) throw new Error('Pedido não encontrado');
    if (opts.ate !== undefined && (!Number.isFinite(opts.ate) || opts.ate <= Date.now())) throw new Error('Informe um horário futuro para retomar');
    if (r.status === 'Rodando') {
      if (r.tipo !== 'jornada') throw new Error('Só jornadas podem ser pausadas enquanto rodam; este pedido termina sozinho');
      r.pausarApos = true;
      r.retomarEm = opts.ate;
      r.motivoEspera = opts.motivo ?? 'Pausa pedida: entra em espera ao fim da etapa atual';
    } else if (r.status === 'Na fila' || r.status === 'Em espera') {
      r.status = 'Em espera';
      r.retomarEm = opts.ate;
      r.motivoEspera = opts.motivo ?? (opts.ate ? 'Adiado manualmente' : 'Em espera manual: retome quando quiser');
    } else throw new Error('Pedido já terminou');
    await this.ctx.db.put(R, id, r);
    this.ctx.events.emit('evento', { tipo: 'pedido.em_espera', id, retomarEm: r.retomarEm });
    return r;
  }

  /** "Passar": tira da espera agora. Numa espera por condição, a verificação roda já. */
  async resume(id: string): Promise<AgentRequest> {
    const r = await this.ctx.db.get<AgentRequest>(R, id);
    if (!r) throw new Error('Pedido não encontrado');
    if (r.status !== 'Em espera') throw new Error('Pedido não está em espera');
    r.status = 'Na fila';
    r.retomarEm = undefined;
    r.pausarApos = undefined;
    r.motivoEspera = undefined;
    await this.ctx.db.put(R, id, r);
    this.ctx.events.emit('evento', { tipo: 'pedido.retomado', id });
    setImmediate(() => this.pump());
    return r;
  }

  /** Agendador: devolve à fila as esperas vencidas. Roda a cada 30 s e na subida (estado fica no banco). */
  async tick(agora = Date.now()): Promise<number> {
    const due = (await this.list()).filter((r) => r.status === 'Em espera' && r.retomarEm !== undefined && r.retomarEm <= agora);
    for (const r of due) {
      r.status = 'Na fila';
      r.retomarEm = undefined;
      r.motivoEspera = undefined;
      await this.ctx.db.put(R, r.id, r);
      this.ctx.events.emit('evento', { tipo: 'pedido.retomado', id: r.id, automatico: true });
    }
    if (due.length) setImmediate(() => this.pump());
    return due.length;
  }

  private timer?: NodeJS.Timeout;
  startScheduler(everyMs = 30_000) {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick().catch(() => {}), everyMs);
    this.timer.unref();
  }
  stopScheduler() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  async pump(): Promise<void> {
    const queued = (await this.list()).filter((r) => r.status === 'Na fila').sort((a, b) => a.prioridade - b.prioridade || a.criadoEm - b.criadoEm);
    for (const r of queued) {
      const lane = r.tipo === 'exportar' || r.tipo === 'codigo' ? r.tipo : r.alvo;
      if (this.busy.has(lane)) continue;
      this.busy.add(lane);
      this.run(r).finally(() => { this.busy.delete(lane); setImmediate(() => this.pump()); });
    }
  }

  /** Espera a fila esvaziar (testes e CLI). */
  async drain(timeoutMs = 600_000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const pending = (await this.list()).some((r) => r.status === 'Na fila' || r.status === 'Rodando');
      if (!pending && this.busy.size === 0) return;
      await new Promise((res) => setTimeout(res, 200));
    }
    throw new Error('fila não esvaziou no tempo');
  }

  private async run(queued: AgentRequest) {
    // relê: o pedido pode ter sido cancelado ou posto em espera entre a listagem e agora
    const r = (await this.ctx.db.get<AgentRequest>(R, queued.id)) ?? queued;
    if (r.status !== 'Na fila') return;
    r.status = 'Rodando';
    r.inicio ??= Date.now();
    await this.ctx.db.put(R, r.id, r);
    this.ctx.events.emit('evento', { tipo: 'pedido.rodando', id: r.id });
    try {
      let result: RunResult | undefined;
      if (r.tipo === 'codigo') {
        // E17: lê o código do app e concilia com o mapa; não usa device nem IA
        const rep = await runCodeMapping(this.ctx, { plataformas: r.plataformas, autor: r.autor });
        r.status = 'Passou';
        const cob = rep.conciliacao.map((c) => `${c.plataforma}: ${c.cobertura.confirmadas} de ${c.cobertura.telasCodigo} telas vistas no device`).join('; ');
        r.mensagem = `${rep.telas.length} telas no código${rep.commit ? ` (commit ${rep.commit.slice(0, 8)})` : ''}. ${cob}.${rep.segredos.length ? ` ${rep.segredos.length} possível(is) segredo(s) no código.` : ''}`;
      } else if (r.tipo === 'exportar') {
        r.arquivos = await this.exportSpecs();
        r.status = 'Passou';
        r.mensagem = `${r.arquivos.length} specs gerados`;
      } else {
        if (r.tipo === 'jornada') { await this.runJourney(r); return; }
        const s = await this.ctx.session(r.alvo);
        if (r.tipo === 'caos') {
          const rep = await runChaos(s, r.objetivo ?? '', parseFaults(r.falhas ?? ''), { flowId: r.fluxo });
          r.status = rep.casos.some((c) => c.veredito === 'fragil') ? 'Falhou' : 'Passou';
          r.mensagem = rep.resumo;
          r.runId = rep.referencia.runId;
          r.fim = Date.now();
          await this.ctx.db.put(R, r.id, r);
          this.ctx.events.emit('evento', { tipo: 'pedido.finalizado', id: r.id, status: r.status });
          return;
        }
        if (r.tipo === 'mapear' || r.tipo === 'conferir_csv') result = await crawl(s, { incremental: r.tipo === 'mapear' });
        else if (r.tipo === 'explorar') result = await explore(s, { maxMinutes: r.minutos ?? 10, modo: r.modo, maxAiUsd: r.tetoUsd });
        else result = await runObjective(s, r.objetivo ?? '', { flowId: r.fluxo, modo: r.modo, maxUsd: r.tetoUsd });
        r.runId = result.runId;
        r.status = result.status === 'passou' ? 'Passou' : result.status === 'parou_em_seguranca' ? 'Interrompido' : result.status === 'erro' ? 'Erro' : 'Falhou';
        r.mensagem = result.message;
        await this.ctx.db.put('runs', result.runId, { ...(await this.ctx.db.get<object>('runs', result.runId)), requestId: r.id, autor: r.autor });
      }
    } catch (e) {
      r.status = 'Erro';
      r.mensagem = (e as Error).message.split('\n')[0];
    }
    r.fim = Date.now();
    await this.ctx.db.put(R, r.id, r);
    await checkBudgetAlerts(this.ctx.db, this.ctx.ledger, this.ctx.config).catch(() => []);
    this.ctx.events.emit('evento', { tipo: 'pedido.finalizado', id: r.id, status: r.status });
  }

  /**
   * Jornada encadeada: roda as etapas em ordem. Numa espera, salva onde parou e libera o alvo;
   * o agendador devolve à fila na hora certa e a jornada continua da etapa seguinte.
   */
  private async runJourney(r: AgentRequest) {
    const etapas = r.etapas ?? [];
    const cal = { fuso: this.ctx.config.limites.fuso, feriados: this.ctx.config.limites.feriados };
    r.historico ??= [];
    const salvar = async () => { await this.ctx.db.put(R, r.id, r); };
    const fim = async (status: AgentRequest['status'], msg: string) => {
      r.status = status; r.mensagem = msg; r.fim = Date.now(); r.pausarApos = undefined;
      await salvar();
      await checkBudgetAlerts(this.ctx.db, this.ctx.ledger, this.ctx.config).catch(() => []);
      this.ctx.events.emit('evento', { tipo: 'pedido.finalizado', id: r.id, status });
    };
    const esperar = async (ate: number | undefined, motivo: string) => {
      r.status = 'Em espera'; r.retomarEm = ate; r.motivoEspera = motivo; r.pausarApos = undefined;
      await salvar();
      this.ctx.events.emit('evento', { tipo: 'pedido.em_espera', id: r.id, retomarEm: ate });
    };
    while ((r.etapa ?? 0) < etapas.length) {
      const i = r.etapa ?? 0;
      const texto = etapas[i];
      const espera = parseEspera(texto);
      if (espera && espera.tipo !== 'condicao') {
        // primeira passada: agenda; retomada: a espera já venceu, segue
        if (r.historico.at(-1)?.etapa === i && r.historico.at(-1)?.status === 'aguardando') {
          r.historico.at(-1)!.status = 'concluida';
          r.etapa = i + 1;
          continue;
        }
        const ate = retomarEm(espera, Date.now(), cal);
        r.historico.push({ etapa: i, texto, status: 'aguardando', em: Date.now(), mensagem: `até ${quando(ate, cal.fuso)}` });
        return esperar(ate, `${texto} (retoma ${quando(ate, cal.fuso)})`);
      }
      const objetivo = espera?.tipo === 'condicao' ? espera.objetivo : texto;
      const s = await this.ctx.session(r.alvo);
      const res = await runObjective(s, objetivo, { flowId: r.fluxo, modo: r.modo, maxUsd: r.tetoUsd });
      r.runId = res.runId;
      await this.ctx.db.put('runs', res.runId, { ...(await this.ctx.db.get<object>('runs', res.runId)), requestId: r.id, autor: r.autor, jornada: r.jornada });
      if (espera?.tipo === 'condicao') {
        if (res.status === 'passou') {
          r.historico.push({ etapa: i, texto, status: 'concluida', runId: res.runId, em: Date.now(), mensagem: 'processamento confirmado' });
          r.prazoCondicao = undefined;
        } else if (res.status === 'parou_em_seguranca') {
          r.historico.push({ etapa: i, texto, status: 'interrompida', runId: res.runId, em: Date.now() });
          return fim('Interrompido', res.message ?? 'parou por segurança');
        } else {
          r.prazoCondicao ??= Date.now() + espera.limiteMs;
          const prox = Date.now() + espera.intervaloMs;
          if (prox > r.prazoCondicao) {
            r.historico.push({ etapa: i, texto, status: 'falhou', runId: res.runId, em: Date.now(), mensagem: 'prazo esgotado' });
            r.prazoCondicao = undefined;
            return fim('Falhou', `Processamento não concluiu no prazo: ${espera.objetivo}`);
          }
          r.historico.push({ etapa: i, texto, status: 'tentativa', runId: res.runId, em: Date.now(), mensagem: `ainda não; nova tentativa ${quando(prox, cal.fuso)}` });
          return esperar(prox, `Aguardando processamento (nova verificação ${quando(prox, cal.fuso)}, prazo ${quando(r.prazoCondicao, cal.fuso)})`);
        }
      } else {
        const st = res.status === 'passou' ? 'concluida' : res.status === 'parou_em_seguranca' ? 'interrompida' : 'falhou';
        r.historico.push({ etapa: i, texto, status: st, runId: res.runId, em: Date.now(), mensagem: res.message?.split('\n')[0] });
        if (st !== 'concluida') return fim(st === 'interrompida' ? 'Interrompido' : res.status === 'erro' ? 'Erro' : 'Falhou', `Etapa ${i + 1} (${texto}): ${res.message?.split('\n')[0] ?? res.status}`);
      }
      r.etapa = i + 1;
      // pausa pedida durante a etapa: lê do banco antes de gravar por cima
      const atual = await this.ctx.db.get<AgentRequest>(R, r.id);
      if (atual?.pausarApos && r.etapa < etapas.length) return esperar(atual.retomarEm, atual.motivoEspera ?? 'Pausada manualmente');
      await salvar();
    }
    return fim('Passou', `Jornada concluída: ${etapas.length} etapas`);
  }

  /** Gera specs das execuções de objetivo que passaram (AGT-506). */
  async exportSpecs(): Promise<string[]> {
    mkdirSync(this.specsDir, { recursive: true });
    const runs = (await this.ctx.db.list<RunResult & { target?: string }>('runs')).filter((x) => x.kind === 'objetivo' && x.status === 'passou');
    const latest = new Map<string, RunResult & { target?: string }>();
    for (const x of runs.sort((a, b) => a.endedAt - b.endedAt)) latest.set(`${x.platform}|${x.objective}`, x);
    const files: string[] = [];
    for (const run of latest.values()) {
      const title = run.objective ?? run.runId;
      const name = slug(title);
      if (run.platform === 'web') {
        const url = this.ctx.config.alvos[run.target ?? '']?.playwright?.url;
        const f = join(this.specsDir, `${name}.web.spec.ts`);
        writeFileSync(f, playwrightSpec({ title, run, url }));
        files.push(f);
      } else {
        const f = join(this.specsDir, `${name}.${run.platform}.spec.ts`);
        writeFileSync(f, webdriverioSpec({ title, run, platform: run.platform }));
        files.push(f);
      }
    }
    return files;
  }
}
