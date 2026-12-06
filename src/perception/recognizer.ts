import type { Recognition, Snapshot } from '../core/types.js';
import type { MapStore, Screen } from '../map/store.js';
import { type AiGateway, BudgetExceeded, parseJson } from '../ai/gateway.js';
import { weightedJaccard } from './normalize.js';
import { dhash, hamming } from './phash.js';
import { metrics } from '../core/metrics.js';

/**
 * Reconhecimento em camadas (AGT-202), da mais barata para a mais cara:
 *   1. hash exato da assinatura, ou âncoras do CSV (AGT-305)
 *   2. Jaccard ponderado sobre os tokens
 *   3. hash perceptual da captura, só para desempatar
 *   4. LLM (local, depois Haiku), só quando nada acima decide
 * Cada resultado diz qual camada decidiu, para o painel medir a economia.
 */

export interface RecognizerOptions {
  accept: number;   // Jaccard a partir do qual aceita direto
  floor: number;    // abaixo disso, nem é candidato
  margin: number;   // diferença mínima entre o 1º e o 2º para não ser ambíguo
  phashMax: number; // distância de Hamming máxima para considerar a mesma tela
  useLlm: boolean;
}

export const DEFAULT_RECOGNIZER: RecognizerOptions = { accept: 0.82, floor: 0.55, margin: 0.06, phashMax: 8, useLlm: true };

const SYSTEM = `Você reconhece telas de um app bancário a partir da árvore de acessibilidade.
Recebe a tela atual e telas candidatas já mapeadas. Responda só JSON: {"tela":"<id do candidato>"} ou {"tela":"nova"}.`;

export class Recognizer {
  constructor(
    private store: MapStore,
    private gateway?: AiGateway,
    private opts: RecognizerOptions = DEFAULT_RECOGNIZER,
  ) {}

  async recognize(snap: Snapshot, ctx: { runId?: string; journey?: string } = {}, shot?: () => Promise<Buffer>): Promise<Recognition & { costUsd: number }> {
    const r = await this.layers(snap, ctx, shot);
    metrics.reconhecimento[r.layer] = (metrics.reconhecimento[r.layer] ?? 0) + 1;
    // Cache de reconhecimento: o que custou Jaccard, captura ou IA vira hash exato na próxima vez
    if (r.screenId && (r.layer === 'jaccard' || r.layer === 'phash' || r.layer === 'llm') && r.confidence >= this.opts.accept - 0.1) {
      await this.store.rememberSignature(r.screenId, snap.signature);
    }
    return r;
  }

  private async layers(snap: Snapshot, ctx: { runId?: string; journey?: string }, shot?: () => Promise<Buffer>): Promise<Recognition & { costUsd: number }> {
    // Camada 1a: hash exato (índice em memória, inclui assinaturas já reconhecidas antes)
    const exact = await this.store.bySignature(snap.platform, snap.signature);
    if (exact) {
      if (exact.signature !== snap.signature) metrics.reconhecimento.assinaturaConhecida++;
      return { screenId: exact.id, layer: 'hash', confidence: 1, costUsd: 0 };
    }
    const screens = await this.store.screens(snap.platform);

    // Camada 1b: âncoras do CSV — todas presentes
    const labels = new Set(snap.elements.map((e) => e.label.toLowerCase()).concat(snap.title.toLowerCase()));
    const anchored = screens.filter((s) => s.anchors.length > 0 && s.anchors.every((a) => labels.has(a.toLowerCase())));
    if (anchored.length === 1) return { screenId: anchored[0].id, layer: 'hash', confidence: 0.99, costUsd: 0 };

    // Camada 2: Jaccard
    const scored = screens
      .map((s) => ({ s, score: weightedJaccard(snap.tokens, s.tokens) }))
      .filter((x) => x.score >= this.opts.floor)
      .sort((a, b) => b.score - a.score);
    const candidates = scored.slice(0, 5).map((x) => ({ screenId: x.s.id, score: Number(x.score.toFixed(3)) }));
    if (scored.length === 0) return { screenId: null, layer: 'nova', confidence: 1, candidates, costUsd: 0 };
    const [top, second] = scored;
    const clear = !second || top.score - second.score >= this.opts.margin;
    if (top.score >= this.opts.accept && clear) return { screenId: top.s.id, layer: 'jaccard', confidence: top.score, candidates, costUsd: 0 };

    // Camada 3: hash perceptual. A captura só é tirada aqui, quando a árvore deixou dúvida.
    const png = snap.screenshot ?? (shot && scored.some((x) => x.s.dhash) ? await shot().catch(() => undefined) : undefined);
    if (png) {
      const h = dhash(png);
      const withHash = scored.filter((x) => x.s.dhash).map((x) => ({ s: x.s, d: hamming(h, x.s.dhash!) })).sort((a, b) => a.d - b.d);
      if (withHash.length && withHash[0].d <= this.opts.phashMax && (withHash.length === 1 || withHash[1].d - withHash[0].d >= 3)) {
        return { screenId: withHash[0].s.id, layer: 'phash', confidence: 1 - withHash[0].d / 64, candidates, costUsd: 0 };
      }
    }

    // Camada 4: LLM
    if (this.opts.useLlm && this.gateway) {
      try {
        const res = await this.gateway.ask({
          task: 'reconhecer_tela', system: SYSTEM, runId: ctx.runId, journey: ctx.journey, platform: snap.platform,
          prompt: `Tela atual:\n${describeSnapshot(snap)}\n\nCandidatos:\n${scored.slice(0, 4).map((x) => `id=${x.s.id}\n${describeScreen(x.s)}`).join('\n\n')}`,
          validate: (t) => { const j = parseJson<{ tela: string }>(t); return !!j && (j.tela === 'nova' || scored.some((x) => x.s.id === j.tela)); },
          maxTokens: 60,
        });
        const j = parseJson<{ tela: string }>(res.text)!;
        return { screenId: j.tela === 'nova' ? null : j.tela, layer: 'llm', confidence: 0.9, candidates, costUsd: res.costUsd };
      } catch (e) {
        if (!(e instanceof BudgetExceeded)) { /* segue para a decisão por regra */ }
      }
    }
    // Sem IA: aceita o melhor se for razoável, senão é tela nova
    if (top.score >= this.opts.accept - 0.1) return { screenId: top.s.id, layer: 'jaccard', confidence: top.score, candidates, costUsd: 0 };
    return { screenId: null, layer: 'nova', confidence: 1 - top.score, candidates, costUsd: 0 };
  }
}

/** Resumo textual curto e sem dados pessoais (usa as formas normalizadas). */
export function describeSnapshot(snap: Snapshot): string {
  const lines = [`título: ${snap.title || '(sem título)'}`];
  for (const e of snap.elements.slice(0, 40)) {
    lines.push(`- ${e.role}${e.editable ? ' (campo)' : ''}${e.count ? ` x${e.count}` : ''}: ${e.shape}`);
  }
  return lines.join('\n');
}

export function describeScreen(s: Screen): string {
  const lines = [`nome: ${s.name}`, `título: ${s.title || '(sem título)'}`];
  for (const e of s.elements.slice(0, 30)) lines.push(`- ${e.role}${e.editable ? ' (campo)' : ''}: ${e.shape ?? e.name}`);
  return lines.join('\n');
}
