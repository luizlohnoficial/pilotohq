import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Servidor do app de demonstração. Simula o backend de homologação:
 * envia "SMS" com OTP (consultável pelo provedor HTTP do agente), aceita Pix e tem um endpoint com defeito.
 */
export interface DemoState { otp?: { code: string; ts: number }; pix: { valor: number; at: number }[] }

export function startDemo(port = 4300): Promise<{ server: Server; state: DemoState; url: string }> {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'app.html'), 'utf8');
  const state: DemoState = { pix: [] };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (url.pathname === '/' || url.pathname === '/index.html') { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(html); return; }
      if (url.pathname === '/api/sms' && req.method === 'POST') {
        state.otp = { code: String(100000 + Math.floor(Math.random() * 900000)), ts: Date.now() };
        res.end('{}'); return;
      }
      if (url.pathname === '/api/sms/validar') { res.statusCode = state.otp && body.trim() === state.otp.code ? 200 : 400; res.end('{}'); return; }
      // Gateway de SMS de homologação: o que o provedor HTTP do agente consulta
      if (url.pathname === '/otp') {
        const since = Number(url.searchParams.get('desde') ?? 0);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(state.otp && state.otp.ts >= since ? { codigo: state.otp.code, enviadoEm: state.otp.ts } : {}));
        return;
      }
      if (url.pathname === '/api/pix') { state.pix.push({ valor: JSON.parse(body || '{}').valor, at: Date.now() }); res.end('{}'); return; }
      if (url.pathname === '/api/investimentos') { res.statusCode = 500; res.end('{"erro":"timeout no core"}'); return; }
      res.statusCode = 404; res.end();
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => {
    const p = (server.address() as { port: number }).port;
    resolve({ server, state, url: `http://localhost:${p}/` });
  }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startDemo(Number(process.env.PORT ?? 4300)).then(({ url }) => console.log(`App demo em ${url}`));
}
