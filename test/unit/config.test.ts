import { describe, expect, it } from 'vitest';
import { pastaArquivos } from '../../src/core/config.js';

describe('pasta dos arquivos (evidências e specs)', () => {
  it('com banco em pasta local, fica junto dele', () => {
    expect(pastaArquivos({ banco: '.agente/dados' })).toBe('.agente/dados');
  });
  it('com PostgreSQL, nunca usa a URL, que traz usuário e senha', () => {
    for (const banco of ['postgres://agente:senha-secreta@pg-qa.interno:5432/agente', 'postgresql://u:p@h/db', 'memory']) {
      const p = pastaArquivos({ banco });
      expect(p).toBe('.agente/arquivos');
      expect(p).not.toContain('senha');
    }
  });
  it('respeita a pasta configurada', () => {
    expect(pastaArquivos({ banco: 'postgres://u:p@h/db', arquivos: '/dados/pilothq' })).toBe('/dados/pilothq');
  });
});
