import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

/**
 * AGT-1702: segredos no código do app. O agente não usa nem guarda o valor: registra arquivo, linha e
 * tipo, mostra só os 4 últimos caracteres e tira a string de qualquer texto de tela.
 */
export interface SecretHit { arquivo: string; linha: number; tipo: string; trecho: string; /** só em memória, nunca persistido */ valor: string }

const TEXT_FILES = /\.(dart|ya?ml|json|arb|plist|xml|gradle|kts|properties|env|xcconfig|swift|kt|java|txt)$|(^|[\\/])\.env(\.\w+)?$/;
const RULES: { tipo: string; re: RegExp; group?: number }[] = [
  { tipo: 'Chave privada', re: /-----BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY-----[\s\S]{20,}?-----END (?:RSA |EC |OPENSSH |)PRIVATE KEY-----/g },
  { tipo: 'Chave de API do Google', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { tipo: 'Chave de acesso AWS', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { tipo: 'Token do GitHub', re: /\bgh[pousr]_[0-9A-Za-z]{36,}\b/g },
  { tipo: 'Token JWT', re: /\beyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\b/g },
  { tipo: 'Chave do Stripe', re: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g },
  { tipo: 'Segredo em variável', re: /\b\w*(?:api[_-]?key|apikey|secret|senha|password|passwd|client[_-]?secret|access[_-]?token|auth[_-]?token|private[_-]?key)\w*\s*[:=]\s*(?:const\s+)?['"]([^'"\s$]{8,})['"]/gi, group: 1 },
];

export function scanSecrets(root: string, files: string[]): SecretHit[] {
  const hits: SecretHit[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    if (!TEXT_FILES.test(f)) continue;
    let text: string;
    try { text = readFileSync(f, 'utf8'); } catch { continue; }
    if (text.length > 1_500_000) continue;
    const arquivo = relative(root, f).split(sep).join('/');
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      for (let m = rule.re.exec(text); m; m = rule.re.exec(text)) {
        const valor = rule.group ? m[rule.group] : m[0];
        // placeholders e exemplos não contam
        if (/^(x+|\*+|changeme|your[_-]?\w*|example\w*|placeholder|todo|<[^>]+>)$/i.test(valor) || /\$\{|\bString\.fromEnvironment\b/.test(m[0])) continue;
        const key = `${arquivo}:${valor}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const linha = text.slice(0, m.index).split('\n').length;
        hits.push({ arquivo, linha, tipo: rule.tipo, trecho: `••••${valor.slice(-4)}`, valor });
      }
    }
  }
  return hits;
}

/** Versão para guardar ou mostrar: sem o valor. */
export const semValor = (h: SecretHit) => ({ arquivo: h.arquivo, linha: h.linha, tipo: h.tipo, trecho: h.trecho });
