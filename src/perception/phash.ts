import { PNG } from 'pngjs';

/**
 * Hash perceptual por diferença (dHash 9x8 → 64 bits). Usado só para desempatar telas
 * parecidas na árvore (camada 3). Barato: roda local, sem IA.
 */
export function dhash(png: Buffer): string {
  const img = PNG.sync.read(png);
  const W = 9, H = 8;
  const gray: number[] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // média da área correspondente
      const x0 = Math.floor((x * img.width) / W), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.width) / W));
      const y0 = Math.floor((y * img.height) / H), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / H));
      let sum = 0, n = 0;
      const step = Math.max(1, Math.floor((x1 - x0) * (y1 - y0) / 400));
      for (let yy = y0; yy < y1; yy += 1) {
        for (let xx = x0; xx < x1; xx += step) {
          const i = (yy * img.width + xx) * 4;
          sum += 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
          n++;
        }
      }
      gray.push(sum / n);
    }
  }
  let bits = 0n;
  for (let y = 0; y < H; y++) for (let x = 0; x < W - 1; x++) {
    bits = (bits << 1n) | (gray[y * W + x] > gray[y * W + x + 1] ? 1n : 0n);
  }
  return bits.toString(16).padStart(16, '0');
}

export function hamming(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

/** Tarja retângulos de preto numa captura PNG (bounds em pixels, ou em pontos com `pointsWidth`). */
export function maskPng(png: Buffer, rects: [number, number, number, number][], scale?: number, pointsWidth?: number): Buffer {
  const img = PNG.sync.read(png);
  const k = scale ?? (pointsWidth ? img.width / pointsWidth : 1);
  for (const [x0, y0, x1, y1] of rects) {
    const ax = Math.max(0, Math.floor(x0 * k)), ay = Math.max(0, Math.floor(y0 * k));
    const bx = Math.min(img.width, Math.ceil(x1 * k)), by = Math.min(img.height, Math.ceil(y1 * k));
    for (let y = ay; y < by; y++) for (let x = ax; x < bx; x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 0;
      img.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(img);
}
