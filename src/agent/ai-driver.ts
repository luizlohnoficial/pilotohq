import { createHash } from 'node:crypto';
import type { Action, RunResult, Snapshot, UiElement } from '../core/types.js';
import { BudgetExceeded, parseJson } from '../ai/gateway.js';
import { describeSnapshot } from '../perception/recognizer.js';
import type { Screen } from '../map/store.js';
import { checkAssertions, parseObjective } from './objective.js';
import type { RunRecorder, Session } from './session.js';

/**
 * Modo "IA total" (estilo DragonCrawl, Uber): a IA decide CADA passo a partir da tela em texto,
 * do objetivo e do histórico, e devolve uma lista ordenada de ações. Não depende do mapa,
 * então se adapta a telas novas e mudanças de layout, ao custo de uma chamada de IA por passo.
 *
 * Travas iguais às do modo econômico, mais as do DragonCrawl:
 * - ação parcialmente inválida é corrigida pelo que existe na tela (elemento mais parecido);
 * - ação totalmente inválida volta para a IA como aviso; persistindo, o agente volta uma tela;
 * - ciclos (mesma ação na mesma tela repetida) são detectados e a próxima sugestão é tentada;
 * - a política de segurança vale para toda ação (confirmações, fluxos liberados, produção);
 * - a IA nunca vê dados da massa: escolhe o NOME do dado ("cpf", "senha"), o agente digita o valor;
 * - teto de custo por execução.
 * O que a IA percorre também alimenta o mapa, então o modo econômico fica melhor a cada execução.
 */

export interface AiSuggestion {
  tipo: 'tocar' | 'digitar' | 'rolar' | 'voltar' | 'concluido' | 'impossivel';
  elemento?: string;
  dado?: string;
  motivo?: string;
}

export interface AiModeOptions {
  flowId?: string;
  journey?: string;
  maxSteps?: number;
  maxUsd?: number;
}

const SYSTEM = `Você é um testador de um app bancário em ambiente de homologação. Seu trabalho é cumprir o objetivo do teste
como uma pessoa faria, uma ação por vez. A cada passo você recebe a tela atual (elementos com chave, papel e texto),
o objetivo, os dados disponíveis (só os nomes) e as últimas ações.

Responda SÓ com JSON:
{"acoes":[{"tipo":"tocar|digitar|rolar|voltar|concluido|impossivel","elemento":"<chave exata da lista>","dado":"<nome do dado, só em digitar>","motivo":"<curto>"}]}

Regras:
- Dê até 3 ações em ordem de preferência; o agente executa a primeira válida.
- "digitar" usa o NOME de um dado disponível (ex.: "cpf"); nunca invente valores. Para teclado numérico use elemento "keypad:numerico".
- Use "concluido" quando a tela atual mostra que o objetivo foi cumprido; "impossivel" se não há como seguir.
- Feche diálogos que atrapalham (novidades, avaliação, biometria) e siga o objetivo.
- Nunca confirme pagamento, Pix ou transferência se o objetivo não pedir para concluir.`;

function norm(s: string) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Corrige uma chave quase certa (texto em vez de chave, caixa diferente, prefixo de papel faltando). */
export function resolveElement(snap: Snapshot, ref: string | undefined): UiElement | undefined {
  if (!ref) return undefined;
  const exact = snap.elements.find((e) => e.key === ref);
  if (exact) return exact;
  const r = norm(ref.replace(/^[a-z]+:/, ''));
  return snap.elements.find((e) => norm(e.label) === r || norm(e.shape) === r)
    ?? snap.elements.find((e) => e.clickable && (norm(e.label).includes(r) || r.includes(norm(e.label))) && e.label.length > 1);
}

function describeForAi(snap: Snapshot): string {
  const lines = [`título: ${snap.title || '(sem título)'}`];
  for (const e of snap.elements.slice(0, 60)) {
    const kind = e.role === 'keypad' ? 'teclado numérico' : e.editable ? 'campo' : e.clickable ? 'tocável' : 'texto';
    lines.push(`- ${e.key} | ${kind}${e.count ? ` (lista com ${e.count})` : ''} | ${e.shape}`);
  }
  return lines.join('\n');
}

export async function runObjectiveAi(s: Session, objective: string, opts: AiModeOptions = {}): Promise<RunResult> {
  const run = s.newRun('objetivo', { objective, journey: opts.journey });
  run.note('modo: IA total (a IA decide cada passo)');
  run.modo = 'ia_total';
  if (!s.d.gateway || s.d.config.ia.desligada) return run.finish('erro', 'Modo IA total precisa da IA ligada e configurada.');
  const parsed = parseObjective(objective);
  const ctx = { mode: 'objetivo' as const, flowId: opts.flowId, amountBrl: parsed.amountBrl };
  const values: Record<string, string> = { ...s.d.config.massa, ...parsed.inputs };
  const dataNames = [...Object.keys(values), 'otp'];
  const maxSteps = opts.maxSteps ?? 40;
  const maxUsd = opts.maxUsd ?? s.d.config.ia.tetoPorExecucaoUsd ?? 0.5;
  const history: string[] = [];
  const seen = new Map<string, number>();
  let spent = 0;
  let feedback = '';
  let invalidStreak = 0;
  let pending: Snapshot | null = null; // leitura feita depois do último toque, reaproveitada

  try {
    await s.d.driver.restart();
    for (let step = 0; step < maxSteps; step++) {
      const snap = pending ?? await s.observe(run);
      pending = null;
      const id = await s.identify(snap, run, true); // aprende o mapa enquanto anda
      const screen: Screen | undefined = id.screen;
      // primeira tela depois de abrir o app vira o início do mapa, se ainda não houver um
      if (step === 0 && screen && !(await s.d.store.startScreen(s.platform))) { screen.tags.push('inicio'); await s.d.store.save(screen); }
      if (!run.journey && screen?.journey) run.journey = screen.journey;
      if (spent >= maxUsd) return run.finish('falhou', `Teto de IA da execução atingido (US$ ${spent.toFixed(4)}).`);

      let res;
      try {
        res = await s.d.gateway.ask({
          task: 'conduzir', runId: run.id, journey: run.journey, platform: s.platform, maxTokens: 300, knownValues: Object.values(s.d.config.massa),
          system: SYSTEM,
          prompt: [
            `Objetivo: ${objective}`,
            `Dados disponíveis (nomes): ${dataNames.join(', ')}`,
            `Últimas ações:\n${history.slice(-8).join('\n') || '(nenhuma)'}`,
            feedback ? `Atenção: ${feedback}` : '',
            `Tela atual:\n${describeForAi(snap)}`,
          ].filter(Boolean).join('\n\n'),
          validate: (t) => Array.isArray(parseJson<{ acoes: unknown[] }>(t)?.acoes),
        });
      } catch (e) {
        if (e instanceof BudgetExceeded) return run.finish('falhou', 'Teto de gasto de IA atingido; rode no modo econômico.');
        throw e;
      }
      spent += res.costUsd;
      run.addCost(res.costUsd, res.tier);
      const decidedBy = (['haiku', 'sonnet', 'opus', 'local'].includes(res.tier) ? res.tier : 'sonnet') as 'haiku';
      const suggestions = parseJson<{ acoes: AiSuggestion[] }>(res.text)!.acoes.slice(0, 3);
      feedback = '';

      // Fim declarado pela IA: confere as verificações do objetivo de forma determinística
      const done = suggestions.find((x) => x.tipo === 'concluido');
      if (done && suggestions[0].tipo === 'concluido') {
        run.step({ screenId: screen?.id ?? null, screenName: screen?.name, layer: id.layer, decidedBy, ms: 0, costUsd: res.costUsd, note: `IA: objetivo cumprido${done.motivo ? ` (${done.motivo})` : ''}` });
        run.assertions = parsed.assertions.filter((a) => a.kind === 'aparece').map((a) => a.text);
        const failed = await checkAssertions(s, run, snap, parsed.assertions, objective);
        if (failed.length) return run.finish('falhou', `A IA considerou concluído, mas a verificação falhou: ${failed.join('; ')}`);
        return run.finish('passou', `Chegou em "${screen?.name ?? snap.title}" (IA total, ${run.steps.length} passos, US$ ${spent.toFixed(4)} de IA)`);
      }
      if (suggestions[0]?.tipo === 'impossivel') return run.finish('falhou', `A IA não encontrou como seguir: ${suggestions[0].motivo ?? ''}`);

      // Executa a primeira sugestão válida
      let executed = false;
      const rejected: string[] = [];
      for (const sug of suggestions) {
        if (sug.tipo === 'concluido' || sug.tipo === 'impossivel') continue;
        let action: Action;
        let el: UiElement | undefined;
        if (sug.tipo === 'voltar') action = { kind: 'back', label: 'voltar' };
        else if (sug.tipo === 'rolar') action = { kind: 'scroll', direction: 'down', label: 'rolar' };
        else {
          el = resolveElement(snap, sug.elemento);
          if (!el) { rejected.push(`"${sug.elemento}" não existe nesta tela`); continue; }
          if (sug.tipo === 'digitar') {
            if (!sug.dado || !(sug.dado in values || sug.dado === 'otp')) { rejected.push(`dado "${sug.dado}" não existe; use um dos nomes da lista`); continue; }
            if (!el.editable && el.role !== 'keypad') { rejected.push(`"${el.key}" não é campo`); continue; }
            action = { kind: el.role === 'keypad' ? 'keypad' : 'type', elementKey: el.key, selector: el.selector, label: el.label, text: `\${${sug.dado.toUpperCase()}}` };
          } else {
            if (!el.clickable) { rejected.push(`"${el.key}" não é tocável`); continue; }
            action = { kind: 'tap', elementKey: el.key, selector: el.selector, label: el.label };
          }
        }
        // ciclo: a mesma ação na mesma tela pela 3ª vez
        const loopKey = createHash('sha1').update(`${snap.signature}|${action.kind}|${action.elementKey ?? ''}`).digest('hex');
        if ((seen.get(loopKey) ?? 0) >= 2) { rejected.push(`"${action.label}" já foi tentado aqui sem efeito (ciclo)`); continue; }
        const v = s.check(action, snap, screen, ctx);
        if (!v.allow) {
          if (v.stop) return run.finish('parou_em_seguranca', v.reason);
          rejected.push(`"${action.label}" bloqueado: ${v.reason}`);
          continue;
        }
        seen.set(loopKey, (seen.get(loopKey) ?? 0) + 1);
        const t0 = Date.now();
        if (action.kind === 'type' || action.kind === 'keypad') {
          const name = sug.dado!;
          const value = name === 'otp'
            ? values.otp ?? (s.d.otp ? await s.d.otp.getOtp({ recipient: values.telefone ?? values.cpf ?? 'padrao', since: s.lastTapAt - 2000 }) : '')
            : values[name];
          if (action.kind === 'keypad') await s.d.driver.typeOnKeypad(value);
          else await s.d.driver.type(action.selector!, value);
          if (parsed.inputs[name] !== undefined) action.text = `\${${name.toUpperCase()}=${value}}`;
        } else {
          await s.act(action, el);
        }
        const ms = Date.now() - t0;
        run.step({ screenId: screen?.id ?? null, screenName: screen?.name, action, layer: id.layer, decidedBy, ms, costUsd: res.costUsd, note: sug.motivo ? `IA: ${sug.motivo}` : undefined });
        history.push(`${screen?.name ?? snap.title}: ${sug.tipo} ${action.label ?? ''}${sug.dado ? ` (${sug.dado})` : ''}`);
        // aprende a transição para o modo econômico
        if (action.kind === 'tap' && screen) {
          const after = await s.observe(run);
          const to = await s.identify(after, run, true);
          if (to.screen && to.screen.id !== screen.id) await s.d.store.addTransition(screen.id, action.elementKey!, to.screen.id, 'tap', ms, s.d.config.build);
          pending = after;
        }
        executed = true;
        break;
      }
      if (!executed) {
        invalidStreak++;
        feedback = `as ações sugeridas não puderam ser feitas: ${rejected.join('; ')}. Escolha outra ação da lista da tela.`;
        run.note(`IA: sugestões recusadas (${rejected.join('; ')})`);
        if (invalidStreak >= 3) {
          await s.d.driver.back();
          history.push('agente: voltou uma tela depois de 3 sugestões inválidas');
          invalidStreak = 0;
        }
      } else invalidStreak = 0;
    }
    return run.finish('falhou', `Não concluiu em ${maxSteps} passos.`);
  } catch (e) {
    return run.finish('erro', (e as Error).message.split('\n')[0]);
  }
}

export { describeSnapshot };
