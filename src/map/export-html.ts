import type { Screen, Transition } from './store.js';

/** Exporta o mapa em HTML navegável (AGT-207). Sem capturas: só nomes e seletores, nada de dado pessoal. */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function mapToHtml(screens: Screen[], transitions: Transition[], title = 'Mapa de telas'): string {
  const byId = new Map(screens.map((s) => [s.id, s]));
  const ids = new Map(screens.map((s, i) => [s.id, `t${i}`]));
  const edges = transitions.filter((t) => ids.has(t.from) && ids.has(t.to) && t.from !== t.to);
  const mermaid = [
    'flowchart LR',
    ...screens.map((s) => `  ${ids.get(s.id)}["${s.name.replace(/["\]]/g, "'")}"]${s.tags.includes('confirmacao_transacao') ? ':::bloq' : s.tags.includes('inicio') ? ':::inicio' : ''}`),
    ...edges.map((t) => `  ${ids.get(t.from)} -->|"${(byId.get(t.from)?.elements.find((e) => e.id === t.elementId)?.name ?? t.elementId).slice(0, 24).replace(/["|]/g, "'")}"| ${ids.get(t.to)}`),
    '  classDef bloq stroke:#c0392b,stroke-width:3px',
    '  classDef inicio stroke:#257de0,stroke-width:3px',
  ].join('\n');
  const journeys = [...new Set(screens.map((s) => s.journey ?? 'Sem jornada'))].sort();
  const sections = journeys.map((j) => `<h2>${esc(j)}</h2>` + screens.filter((s) => (s.journey ?? 'Sem jornada') === j).map((s) => `
<details id="${esc(s.id)}"><summary><b>${esc(s.name)}</b> <code>${esc(s.id)}</code> ${s.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join(' ')}</summary>
<table><thead><tr><th>Elemento</th><th>Tipo</th><th>Seletor</th><th>Origem</th><th>Leva a</th></tr></thead><tbody>
${s.elements.map((e) => {
    const to = edges.find((t) => t.from === s.id && t.elementId === e.id)?.to ?? e.targetScreenId;
    return `<tr><td>${esc(e.name)}${e.blocked ? ' <span class="tag">bloqueado</span>' : ''}</td><td>${esc(e.role)}</td><td><code>${esc(`${e.selector.type}=${e.selector.value}`)}</code></td><td>${e.source}${e.csvStatus ? ` · ${e.csvStatus}` : ''}</td><td>${to ? `<a href="#${esc(to)}">${esc(byId.get(to)?.name ?? to)}</a>` : ''}</td></tr>`;
  }).join('\n')}
</tbody></table></details>`).join('')).join('\n');
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:24px;max-width:1100px;color:#1d2433}h1{font-size:24px}h2{margin-top:28px;font-size:18px}
details{border:1px solid #d8dde6;border-radius:8px;padding:8px 12px;margin:8px 0}table{border-collapse:collapse;width:100%;margin-top:8px;font-size:13.5px}
th,td{text-align:left;padding:4px 8px;border-bottom:1px solid #eef0f4}code{font-size:12.5px;background:#f3f5f8;padding:1px 4px;border-radius:4px}
.tag{font-size:12px;background:#eef3fb;border-radius:999px;padding:1px 8px}.mermaid{overflow:auto;border:1px solid #d8dde6;border-radius:8px;padding:12px}</style></head>
<body><h1>${esc(title)}</h1><p>${screens.length} telas, ${edges.length} transições. Gerado em ${new Date().toLocaleString('pt-BR')}.</p>
<pre class="mermaid">${esc(mermaid)}</pre>${sections}
<script type="module">import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';mermaid.initialize({startOnLoad:true,securityLevel:'strict'});</script>
</body></html>`;
}
