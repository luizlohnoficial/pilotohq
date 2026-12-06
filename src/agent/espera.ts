/**
 * Esperas dentro de uma jornada: processos assíncronos que não acontecem na hora
 * (agendamento que efetiva às 22h, lote noturno, compensação no próximo dia útil, retorno de parceiro).
 *
 * Uma etapa de espera é escrita em português, como os objetivos, e o painel monta o texto:
 *   "Aguardar 30 minutos"                       duração fixa
 *   "Aguardar até 22:00"                        próximo 22:00 (hoje ou amanhã)
 *   "Aguardar até 06:00 do próximo dia útil"    pula fim de semana e feriados cadastrados
 *   "Aguardar processamento: Ver o extrato e verificar que aparece Pix agendado (a cada 15 min, até 6 h)"
 *                                               repete a verificação até passar ou estourar o limite
 *
 * A jornada fica "Em espera" na fila, com o horário de retomada salvo no banco: sobrevive a reinício
 * do agente, não prende device nem gasta IA enquanto espera.
 */

export type Espera =
  | { tipo: 'duracao'; ms: number; texto: string }
  | { tipo: 'horario'; hora: number; minuto: number; diaUtil: boolean; texto: string }
  | { tipo: 'condicao'; objetivo: string; intervaloMs: number; limiteMs: number; texto: string };

const UNIDADE: Record<string, number> = { s: 1_000, seg: 1_000, segundo: 1_000, segundos: 1_000, min: 60_000, minuto: 60_000, minutos: 60_000, h: 3_600_000, hora: 3_600_000, horas: 3_600_000, dia: 86_400_000, dias: 86_400_000 };
const dur = (n: string, u: string) => Number(n.replace(',', '.')) * (UNIDADE[u.toLowerCase()] ?? NaN);

export const ESPERA_RE = /^\s*(aguardar|esperar)\b/i;

/** Lê uma etapa de espera. Devolve null se o texto não é espera; lança erro se é espera mal escrita. */
export function parseEspera(texto: string): Espera | null {
  const t = texto.trim();
  if (!ESPERA_RE.test(t)) return null;
  const sem = t.normalize('NFD').replace(/[̀-ͯ]/g, '');
  let m = sem.match(/^(?:aguardar|esperar)\s+processamento\s*:\s*(.+?)\s*(?:\(([^)]*)\))?\s*$/i);
  if (m) {
    const objetivo = t.slice(t.indexOf(':') + 1).replace(/\s*\([^)]*\)\s*$/, '').trim();
    const opts = m[2] ?? '';
    const cada = opts.match(/a cada\s+(\d+(?:[.,]\d+)?)\s*(\w+)/i);
    const ate = opts.match(/ate\s+(\d+(?:[.,]\d+)?)\s*(\w+)/i);
    const intervaloMs = cada ? dur(cada[1], cada[2]) : 15 * 60_000;
    const limiteMs = ate ? dur(ate[1], ate[2]) : 4 * 3_600_000;
    if (!objetivo) throw new Error(`Espera sem verificação: "${t}"`);
    if (!Number.isFinite(intervaloMs) || !Number.isFinite(limiteMs) || intervaloMs < 60_000 || limiteMs < intervaloMs || limiteMs > 7 * 86_400_000)
      throw new Error(`Espera inválida: "${t}". Use "(a cada 15 min, até 6 h)", intervalo de 1 min ou mais e limite de até 7 dias`);
    return { tipo: 'condicao', objetivo, intervaloMs, limiteMs, texto: t };
  }
  m = sem.match(/^(?:aguardar|esperar)\s+ate\s+(?:as\s+)?(\d{1,2})[:h](\d{2})?\s*(do\s+proximo\s+dia\s+util|em\s+dia\s+util|\(dia\s+util\))?\s*$/i);
  if (m) {
    const hora = Number(m[1]), minuto = Number(m[2] ?? 0);
    if (hora > 23 || minuto > 59) throw new Error(`Horário inválido: "${t}"`);
    return { tipo: 'horario', hora, minuto, diaUtil: !!m[3], texto: t };
  }
  m = sem.match(/^(?:aguardar|esperar)\s+(\d+(?:[.,]\d+)?)\s*(\w+)\s*$/i);
  if (m) {
    const ms = dur(m[1], m[2]);
    if (!Number.isFinite(ms) || ms <= 0 || ms > 7 * 86_400_000) throw new Error(`Duração inválida: "${t}" (use segundos, minutos, horas ou dias; até 7 dias)`);
    return { tipo: 'duracao', ms, texto: t };
  }
  throw new Error(`Não entendi a espera "${t}". Exemplos: "Aguardar 30 minutos", "Aguardar até 22:00", "Aguardar até 06:00 do próximo dia útil", "Aguardar processamento: <verificação> (a cada 15 min, até 6 h)"`);
}

/** Partes da data no fuso (sem depender do fuso do servidor). */
function partes(ts: number, fuso: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short' });
  const p = Object.fromEntries(f.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second, wd: p.weekday as string };
}

/** Converte hora local do fuso em instante UTC. */
function localParaUtc(y: number, m: number, d: number, h: number, mi: number, fuso: string): number {
  const palpite = Date.UTC(y, m - 1, d, h, mi);
  const p = partes(palpite, fuso);
  const desvio = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - palpite;
  return palpite - desvio;
}

export interface Calendario { fuso?: string; feriados?: string[] }

export function ehDiaUtil(ts: number, cal: Calendario = {}): boolean {
  const p = partes(ts, cal.fuso ?? 'America/Sao_Paulo');
  if (p.wd === 'Sat' || p.wd === 'Sun') return false;
  const iso = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
  return !(cal.feriados ?? []).includes(iso);
}

/** Quando retomar uma espera de duração ou horário, a partir de `agora`. */
export function retomarEm(e: Espera, agora: number, cal: Calendario = {}): number {
  if (e.tipo === 'duracao') return agora + e.ms;
  if (e.tipo === 'condicao') return agora + e.intervaloMs;
  const fuso = cal.fuso ?? 'America/Sao_Paulo';
  const hoje = partes(agora, fuso);
  for (let i = 0; i < 40; i++) {
    const base = Date.UTC(hoje.y, hoje.m - 1, hoje.d + i, 12);
    const dia = new Date(base);
    const ts = localParaUtc(dia.getUTCFullYear(), dia.getUTCMonth() + 1, dia.getUTCDate(), e.hora, e.minuto, fuso);
    if (ts <= agora) continue;
    if (e.diaUtil && !ehDiaUtil(ts, cal)) continue;
    return ts;
  }
  throw new Error('Não achei um dia útil nos próximos 40 dias: confira os feriados cadastrados');
}

/** "06/12 22:00" no fuso, para mensagens e painel. */
export function quando(ts: number, fuso = 'America/Sao_Paulo'): string {
  const p = partes(ts, fuso);
  const z = (n: number) => String(n).padStart(2, '0');
  return `${z(p.d)}/${z(p.m)} ${z(p.h)}:${z(p.mi)}`;
}
