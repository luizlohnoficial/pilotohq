import { describe, expect, it } from 'vitest';
import { ehDiaUtil, parseEspera, quando, retomarEm } from '../../src/agent/espera.js';
import { validateJourneys } from '../../src/core/journeys.js';

const SP = (s: string) => Date.parse(s + '-03:00'); // horário de Brasília

describe('esperas de jornada (processos assíncronos)', () => {
  it('entende duração, horário, dia útil e processamento', () => {
    expect(parseEspera('Ver o extrato')).toBeNull();
    expect(parseEspera('Aguardar 30 minutos')).toMatchObject({ tipo: 'duracao', ms: 1_800_000 });
    expect(parseEspera('Esperar 2 horas')).toMatchObject({ tipo: 'duracao', ms: 7_200_000 });
    expect(parseEspera('Aguardar até 22:00')).toMatchObject({ tipo: 'horario', hora: 22, minuto: 0, diaUtil: false });
    expect(parseEspera('Aguardar até às 6h do próximo dia útil')).toMatchObject({ tipo: 'horario', hora: 6, minuto: 0, diaUtil: true });
    expect(parseEspera('Aguardar processamento: Ver o extrato e verificar que aparece Pix agendado (a cada 15 min, até 6 h)'))
      .toMatchObject({ tipo: 'condicao', objetivo: 'Ver o extrato e verificar que aparece Pix agendado', intervaloMs: 900_000, limiteMs: 21_600_000 });
    expect(() => parseEspera('Aguardar um pouco')).toThrow(/Não entendi/);
    expect(() => parseEspera('Aguardar até 25:00')).toThrow(/Horário inválido/);
    expect(() => parseEspera('Aguardar 30 dias')).toThrow(/até 7 dias/);
    expect(() => parseEspera('Aguardar processamento: Ver o extrato (a cada 10 s, até 1 h)')).toThrow(/1 min/);
  });
  it('calcula a retomada no fuso de Brasília, pulando fim de semana e feriado', () => {
    const sex20h = SP('2026-12-04T20:00:00');
    expect(quando(retomarEm(parseEspera('Aguardar até 22:00')!, sex20h))).toBe('04/12 22:00');
    expect(quando(retomarEm(parseEspera('Aguardar até 06:00')!, sex20h))).toBe('05/12 06:00');
    // sexta 20h + "próximo dia útil" → segunda 06:00
    expect(quando(retomarEm(parseEspera('Aguardar até 06:00 do próximo dia útil')!, sex20h))).toBe('07/12 06:00');
    // com feriado na segunda → terça
    expect(quando(retomarEm(parseEspera('Aguardar até 06:00 do próximo dia útil')!, sex20h, { feriados: ['2026-12-07'] }))).toBe('08/12 06:00');
    expect(ehDiaUtil(SP('2026-12-25T10:00:00'), { feriados: ['2026-12-25'] })).toBe(false);
    expect(retomarEm(parseEspera('Aguardar 30 minutos')!, 1000)).toBe(1000 + 1_800_000);
  });
  it('jornada com espera mal escrita não salva', () => {
    expect(validateJourneys([{ nome: 'Pix agendado', telas: 'pix', objetivos: ['Agendar Pix', 'Aguardar amanhã'] }])).toMatch(/Não entendi a espera/);
    expect(validateJourneys([{ nome: 'Pix agendado', telas: 'pix', objetivos: ['Agendar Pix', 'Aguardar até 22:00', 'Ver o extrato'] }])).toBeNull();
  });
});
