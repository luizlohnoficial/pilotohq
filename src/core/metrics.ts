/** Contadores de cache e de camadas, em memória, expostos em /api/saude para medir a velocidade ganha. */
export const metrics = {
  cacheIa: { memoria: 0, banco: 0, falta: 0 },
  reconhecimento: { hash: 0, assinaturaConhecida: 0, jaccard: 0, phash: 0, llm: 0, nova: 0 } as Record<string, number>,
  caminho: { cache: 0, calculado: 0 },
  painel: { cache: 0, montado: 0 },
};

export function hitRate(hit: number, miss: number): string {
  const t = hit + miss;
  return t ? `${((hit / t) * 100).toFixed(1)}%` : '–';
}

/** LRU simples em memória (Map mantém ordem de inserção). */
export class Lru<V> {
  private m = new Map<string, V>();
  constructor(private max = 2000) {}
  get(k: string): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) { this.m.delete(k); this.m.set(k, v); }
    return v;
  }
  set(k: string, v: V) {
    this.m.delete(k);
    this.m.set(k, v);
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value!);
  }
  clear() { this.m.clear(); }
  get size() { return this.m.size; }
}
