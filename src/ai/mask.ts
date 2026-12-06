/**
 * Mascaramento LGPD (AGT-402). Roda em todo texto antes de qualquer chamada de IA
 * e antes de gravar logs (AGT-1103). Na dúvida, mascara.
 */

export interface MaskOptions {
  /** Nomes, chaves Pix e outros dados da massa de teste que devem sumir. */
  knownValues?: string[];
}

function luhn(digits: string): boolean {
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

const RULES: { name: string; re: RegExp; to: string | ((m: string) => string) }[] = [
  // credenciais em mensagens de erro, logs e capacidades (BrowserStack, IA, Azure)
  { name: 'segredo', re: /((?<![A-Za-z])"?(?:accessKey|access_key|apiKey|api_key|api-key|x-api-key|authorization|password|senha|token|pat|key)"?\s*[:=]\s*"?)(?:Basic |Bearer )?[^",\s}&]+/gi, to: '$1[SEGREDO]' },
  { name: 'segredo', re: /(https?:\/\/)[^\/\s:@]+:[^\/\s@]+@/gi, to: '$1[SEGREDO]@' },
  { name: 'email', re: /[\w.+-]+@[\w-]+\.[\w.-]+/g, to: '[EMAIL]' },
  { name: 'cartao', re: /\b(?:\d[ -]?){13,19}\b/g, to: (m) => (luhn(m.replace(/\D/g, '')) ? '[CARTAO]' : m) },
  { name: 'cnpj', re: /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, to: '[CNPJ]' },
  { name: 'cpf', re: /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, to: '[CPF]' },
  { name: 'telefone', re: /(?:\+?55\s?)?\(?\b\d{2}\)?\s?9?\d{4}-?\d{4}\b/g, to: '[TELEFONE]' },
  { name: 'valor', re: /R\$\s?-?[\d.]+(?:,\d{2})?/g, to: 'R$ [VALOR]' },
  { name: 'conta', re: /\b(conta|ag[êe]ncia|ag\.?|c\/c)\s*:?\s*\d[\d.-]*/gi, to: '$1 [NUM]' },
  { name: 'chave_aleatoria', re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, to: '[CHAVE]' },
  { name: 'numero_longo', re: /\b\d{5,}\b/g, to: '[NUM]' },
];

export function mask(text: string, opts: MaskOptions = {}): { text: string; hits: Record<string, number> } {
  const hits: Record<string, number> = {};
  let out = text;
  for (const v of (opts.knownValues ?? []).filter((x) => x && x.length >= 3).sort((a, b) => b.length - a.length)) {
    const re = new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    out = out.replace(re, () => { hits.massa = (hits.massa ?? 0) + 1; return '[DADO]'; });
  }
  for (const r of RULES) {
    out = out.replace(r.re, (...args) => {
      const m = args[0] as string;
      const rep = typeof r.to === 'function' ? r.to(m) : m.replace(r.re, r.to);
      if (rep !== m) hits[r.name] = (hits[r.name] ?? 0) + 1;
      r.re.lastIndex = 0;
      return rep;
    });
  }
  return { text: out, hits };
}

/** Verificação final: devolve o tipo de dado pessoal que sobrou, ou null. */
export function findPii(text: string): string | null {
  for (const r of RULES) {
    if (r.name === 'numero_longo' || r.name === 'segredo') continue; // segredos já saem como [SEGREDO]
    r.re.lastIndex = 0;
    const m = text.match(r.re);
    if (!m) continue;
    if (r.name === 'cartao' && !m.some((x) => luhn(x.replace(/\D/g, '')))) continue;
    return r.name;
  }
  return null;
}

/** Para logs: mascara e nunca falha. */
export function safeLog(text: string): string {
  return mask(text).text;
}
