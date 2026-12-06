import { AgentError } from '../core/types.js';

/**
 * Integração com a API REST do BrowserStack, usada pelo painel de configuração:
 * testar credenciais e plano, listar devices, enviar o APK/IPA de homologação e listar apps enviados.
 */
export interface BsCreds { user: string; key: string }

// Lidos a cada chamada: permite apontar para um proxy corporativo ou para um simulador nos testes
const BS_API = () => process.env.AGENTE_BS_API ?? 'https://api-cloud.browserstack.com';
const BS_AUTOMATE_API = () => process.env.AGENTE_BS_AUTOMATE_API ?? 'https://api.browserstack.com';

function auth(c: BsCreds) {
  if (!c.user || !c.key) throw new AgentError('BROWSERSTACK', 'Informe usuário e chave do BrowserStack');
  return { authorization: `Basic ${Buffer.from(`${c.user}:${c.key}`).toString('base64')}` };
}

async function get<T>(url: string, c: BsCreds): Promise<T> {
  const r = await fetch(url, { headers: auth(c), signal: AbortSignal.timeout(15_000) });
  if (r.status === 401) throw new AgentError('BROWSERSTACK', 'Usuário ou chave do BrowserStack recusados');
  if (!r.ok) throw new AgentError('BROWSERSTACK', `BrowserStack respondeu ${r.status}`);
  return (await r.json()) as T;
}

export interface BsPlanStatus {
  appAutomate?: { plano: string; paralelosPermitidos: number; paralelosEmUso: number; naFila: number } | { erro: string };
  automate?: { plano: string; paralelosPermitidos: number; paralelosEmUso: number; naFila: number } | { erro: string };
}

export async function testBrowserStack(c: BsCreds, base = BS_API(), automateBase = BS_AUTOMATE_API()): Promise<BsPlanStatus> {
  type Plan = { automate_plan?: string; parallel_sessions_max_allowed: number; parallel_sessions_running: number; queued_sessions?: number };
  const map = (p: Plan) => ({ plano: p.automate_plan ?? 'App Automate', paralelosPermitidos: p.parallel_sessions_max_allowed, paralelosEmUso: p.parallel_sessions_running, naFila: p.queued_sessions ?? 0 });
  const [app, web] = await Promise.allSettled([get<Plan>(`${base}/app-automate/plan.json`, c), get<Plan>(`${automateBase}/automate/plan.json`, c)]);
  if (app.status === 'rejected' && web.status === 'rejected') throw app.reason;
  return {
    appAutomate: app.status === 'fulfilled' ? map(app.value) : { erro: (app.reason as Error).message },
    automate: web.status === 'fulfilled' ? map(web.value) : { erro: (web.reason as Error).message },
  };
}

export async function listDevices(c: BsCreds, base = BS_API()): Promise<{ os: string; os_version: string; device: string }[]> {
  return get(`${base}/app-automate/devices.json`, c);
}

export async function recentApps(c: BsCreds, base = BS_API()): Promise<{ app_name: string; app_version?: string; app_url: string; custom_id?: string; uploaded_at: string }[]> {
  const r = await get<unknown>(`${base}/app-automate/recent_apps`, c);
  return Array.isArray(r) ? r : [];
}

/** Envia o app por URL pública/interna (ex.: artefato do pipeline) ou pelo arquivo. Devolve o bs://. */
export async function uploadApp(c: BsCreds, src: { url?: string; file?: Buffer; fileName?: string; customId?: string }, base = BS_API()): Promise<{ appUrl: string; customId?: string }> {
  const form = new FormData();
  if (src.url) form.set('url', src.url);
  else if (src.file) form.set('file', new Blob([new Uint8Array(src.file)]), src.fileName ?? 'app.apk');
  else throw new AgentError('BROWSERSTACK', 'Informe a URL ou o arquivo do app');
  if (src.customId) form.set('custom_id', src.customId);
  const r = await fetch(`${base}/app-automate/upload`, { method: 'POST', headers: auth(c), body: form, signal: AbortSignal.timeout(300_000) });
  const j = (await r.json().catch(() => ({}))) as { app_url?: string; custom_id?: string; error?: string };
  if (!r.ok || !j.app_url) throw new AgentError('BROWSERSTACK', `Upload recusado: ${j.error ?? r.status}`);
  return { appUrl: j.app_url, customId: j.custom_id };
}

/**
 * Marca a sessão depois de encerrada (doc: PUT /app-automate/sessions/{id}.json e
 * PUT /automate/sessions/{id}.json). Motivo opcional, até 256 caracteres.
 */
export async function markSession(c: BsCreds, sessionId: string, status: 'passed' | 'failed', reason: string, produto: 'app' | 'web', base = produto === 'app' ? BS_API() : BS_AUTOMATE_API()): Promise<void> {
  const path = produto === 'app' ? `/app-automate/sessions/${encodeURIComponent(sessionId)}.json` : `/automate/sessions/${encodeURIComponent(sessionId)}.json`;
  const r = await fetch(`${base}${path}`, { method: 'PUT', headers: { ...auth(c), 'content-type': 'application/json' }, body: JSON.stringify({ status, reason: reason.slice(0, 256) }), signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new AgentError('BROWSERSTACK', `BrowserStack respondeu ${r.status} ao marcar a sessão`);
}

/** O BrowserStack apaga apps 30 dias após o último uso: alerta para o bs:// configurado em um alvo. */
export const BS_RETENCAO_DIAS = 30;
export function appExpirando(uploadedAt: string, agora = Date.now()): boolean {
  const t = Date.parse(uploadedAt);
  return Number.isFinite(t) && agora - t > (BS_RETENCAO_DIAS - 5) * 86_400_000;
}
