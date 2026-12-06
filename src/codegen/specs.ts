import type { Action, RunResult, Selector } from '../core/types.js';
import { wdioSelector } from '../drivers/appium.js';

/**
 * Gera specs que rodam sem IA a partir de uma execução que passou (AGT-506, AGT-803).
 * Os seletores vêm do mapa; o spec fica no repositório de testes e roda em qualquer pipeline.
 */

const q = (s: string) => JSON.stringify(s);

function pwLocator(sel: Selector): string {
  switch (sel.type) {
    case 'role': {
      const [role, ...rest] = sel.value.split('|');
      const name = rest.join('|');
      return name ? `page.getByRole(${q(role)}, { name: ${q(name)}, exact: true })` : `page.getByRole(${q(role)})`;
    }
    case 'test_id': return `page.getByTestId(${q(sel.value)})`;
    case 'css': return `page.locator(${q(sel.value)})`;
    case 'xpath': return `page.locator(${q(`xpath=${sel.value}`)})`;
    case 'id': return `page.locator(${q(`[id="${sel.value}"]`)})`;
    default: return `page.getByText(${q(sel.value)}, { exact: true })`;
  }
}

export interface SpecInput {
  title: string;
  run: RunResult;
  finalAssertions?: string[];
  url?: string;
}

/** `${CPF}` → process.env.CPF ?? ''; `${VALOR=1,00}` → process.env.VALOR ?? '1,00'. */
export function valueExpr(text: string | undefined): string {
  const m = (text ?? '').match(/^\$\{(\w+)(?:=(.*))?\}$/);
  if (!m) return q(text ?? '');
  if (m[1] === 'OTP') return 'await otp()';
  return `process.env.${m[1]} ?? ${q(m[2] ?? '')}`;
}

/** OTP no spec: variável OTP fixa, ou consulta ao gateway de SMS de homologação (OTP_URL), como o agente faz. */
const OTP_HELPER = [
  `const inicio = Date.now();`,
  `const otp = async (): Promise<string> => {`,
  `  if (process.env.OTP) return process.env.OTP;`,
  `  for (let i = 0; i < 60; i++) {`,
  `    const r = await fetch(\`\${process.env.OTP_URL}?destinatario=\${process.env.TELEFONE ?? ''}&desde=\${inicio}\`).catch(() => null);`,
  `    const j = r && r.ok ? await r.json() as { codigo?: string; code?: string } : {};`,
  `    if (j.codigo ?? j.code) return String(j.codigo ?? j.code);`,
  `    await new Promise((res) => setTimeout(res, 500));`,
  `  }`,
  `  throw new Error('OTP não chegou');`,
  `};`,
];

export function envVars(run: RunResult): string[] {
  const out = new Set<string>();
  for (const st of run.steps) { const m = st.action?.text?.match(/^\$\{(\w+)/); if (m) out.add(m[1]); }
  return [...out];
}

function usesOtp(run: RunResult) { return run.steps.some((x) => x.action?.text === '${OTP}'); }

function actions(run: RunResult): Action[] {
  return run.steps.map((s) => s.action).filter((a): a is Action => !!a && !!(a.selector || a.kind === 'back' || a.kind === 'keypad'));
}

export function playwrightSpec(i: SpecInput): string {
  const lines = [
    `// Gerado pelo agente de testes com IA a partir da execução ${i.run.runId}.`,
    `// Roda sem IA. Dados da massa vêm de variáveis de ambiente: ${envVars(i.run).join(', ') || 'nenhuma'}.`,
    `import { test, expect } from '@playwright/test';`,
    ``,
    ...(usesOtp(i.run) ? ['', ...OTP_HELPER] : []),
    ``,
    `test(${q(i.title)}, async ({ page }) => {`,
    `  await page.goto(process.env.BASE_URL ?? ${q(i.url ?? 'http://localhost:4300')});`,
  ];
  lines.push(`  // teclado virtual embaralhado: toca pelo rótulo`, `  const typeKeypad = async (v: string) => { for (const k of v) await page.getByRole('button', { name: k, exact: true }).click(); };`);
  for (const a of actions(i.run)) {
    if (a.kind === 'back') lines.push(`  await page.goBack();`);
    else if (a.kind === 'keypad') lines.push(`  await typeKeypad(${valueExpr(a.text)});`);
    else if (a.kind === 'type') lines.push(`  await ${pwLocator(a.selector!)}.fill(${valueExpr(a.text)});`);
    else if (a.kind === 'tap' && a.optional) lines.push(`  { const l = ${pwLocator(a.selector!)}; await l.waitFor({ timeout: 1500 }).then(() => l.click(), () => {}); } // diálogo transitório`);
    else if (a.kind === 'tap') lines.push(`  await ${pwLocator(a.selector!)}.click();`);
  }
  for (const text of i.finalAssertions ?? i.run.assertions ?? []) lines.push(`  await expect(page.getByText(${q(text)}, { exact: false }).first()).toBeVisible();`);
  lines.push(`});`, ``);
  return lines.join('\n');
}

export function webdriverioSpec(i: SpecInput & { platform: 'android' | 'ios' }): string {
  const sel = (s: Selector) => q(wdioSelector(i.platform, s));
  const lines = [
    `// Gerado pelo agente de testes com IA a partir da execução ${i.run.runId}.`,
    `// Roda sem IA no WebdriverIO + Appium (local ou BrowserStack). Variáveis: ${envVars(i.run).join(', ') || 'nenhuma'}.`,
    `import { $, driver, expect } from '@wdio/globals';`,
    ``,
    `const tap = async (s: string) => { const el = await $(s); await el.waitForDisplayed({ timeout: 8000 }); await el.click(); };`,
    `const typeKeypad = async (v: string) => { for (const k of v) await tap(\`~\${k}\`); };`,
    ``,
    ...(usesOtp(i.run) ? OTP_HELPER : []),
    ``,
    `describe(${q(i.title)}, () => {`,
    `  it('executa o fluxo', async () => {`,
  ];
  for (const a of actions(i.run)) {
    if (a.kind === 'back') lines.push(`    await driver.back();`);
    else if (a.kind === 'keypad') lines.push(`    await typeKeypad(${valueExpr(a.text)});`);
    else if (a.kind === 'type') lines.push(`    await $(${sel(a.selector!)}).setValue(${valueExpr(a.text)});`);
    else if (a.kind === 'tap' && a.optional) lines.push(`    if (await $(${sel(a.selector!)}).isExisting()) await tap(${sel(a.selector!)}); // diálogo transitório`);
    else if (a.kind === 'tap') lines.push(`    await tap(${sel(a.selector!)});`);
  }
  for (const text of i.finalAssertions ?? i.run.assertions ?? []) {
    const s = i.platform === 'android' ? `android=new UiSelector().textContains(${q(text).slice(1, -1).replace(/"/g, '\\"')})` : `-ios predicate string:label CONTAINS "${text}"`;
    lines.push(`    await expect($(${q(s)})).toBeDisplayed();`);
  }
  lines.push(`  });`, `});`, ``);
  return lines.join('\n');
}
