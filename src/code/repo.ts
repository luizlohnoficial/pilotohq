import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { AgentError } from '../core/types.js';

const run = promisify(execFile);

/**
 * AGT-1701: o repositório do app Flutter, configurado no painel.
 * - git: clone raso (depth 1) da branch ou tag do build de homologação. O token vai num cabeçalho
 *   HTTP só daquele comando, nunca na URL nem no .git/config, e some de qualquer mensagem de erro.
 * - local: uma pasta já presente na máquina do agente (checkout feito pelo pipeline).
 * Só leitura: o agente nunca faz commit nem push.
 */
export interface CodeRepoConfig {
  tipo: 'git' | 'local';
  url?: string;
  branch?: string;
  /** PAT do Azure Repos ou token do GitHub (cifrado no banco). */
  token?: string;
  /** Usuário do Basic auth: vazio no Azure Repos, x-access-token no GitHub. */
  usuario?: string;
  caminho?: string;
  /** Subpasta do app dentro do repositório (onde fica o pubspec.yaml). */
  pastaApp?: string;
}

export interface RepoCheckout { dir: string; appDir: string; commit?: string; branch?: string; origem: string }

export function validateRepoConfig(c: CodeRepoConfig): string | null {
  if (c.tipo === 'local') return c.caminho ? null : 'Informe a pasta do código';
  if (c.tipo !== 'git') return 'Tipo de repositório deve ser git ou local';
  if (!c.url) return 'Informe a URL do repositório';
  let u: URL;
  try { u = new URL(c.url); } catch { return 'URL do repositório inválida'; }
  if (!['https:', 'file:'].includes(u.protocol)) return 'Use HTTPS (ou file:// para testes)';
  if (u.username || u.password) return 'Não coloque usuário ou token na URL: use o campo de token';
  if (c.branch && !/^[\w./-]{1,120}$/.test(c.branch)) return 'Branch ou tag inválida';
  if (c.pastaApp && (c.pastaApp.includes('..') || c.pastaApp.startsWith('/'))) return 'Pasta do app deve ser relativa ao repositório';
  return null;
}

const hide = (s: string, token?: string) => {
  let out = s.replace(/Authorization:[^\n]*/gi, 'Authorization: ••••');
  if (token) out = out.split(token).join('••••');
  return out.replace(/https:\/\/[^@\s]+@/g, 'https://••••@');
};

async function git(args: string[], cwd: string | undefined, token?: string, header?: string) {
  const full = header ? ['-c', `http.extraHeader=${header}`, ...args] : args;
  try {
    const { stdout } = await run('git', full, { cwd, timeout: 180_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' } });
    return stdout.trim();
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    throw new AgentError('REPOSITORIO', `git ${args[0]} falhou: ${hide(String(err.stderr || err.message || e), token).trim().split('\n').slice(-2).join(' ').slice(0, 300)}`);
  }
}

export async function checkout(c: CodeRepoConfig, workDir: string): Promise<RepoCheckout> {
  const erro = validateRepoConfig(c);
  if (erro) throw new AgentError('REPOSITORIO', erro);
  if (c.tipo === 'local') {
    const dir = c.caminho!;
    if (!existsSync(dir)) throw new AgentError('REPOSITORIO', `Pasta não encontrada: ${dir}`);
    const commit = existsSync(join(dir, '.git')) ? await git(['rev-parse', 'HEAD'], dir).catch(() => undefined) : undefined;
    return { dir, appDir: join(dir, c.pastaApp ?? ''), commit, origem: `pasta local ${dir}` };
  }
  const header = c.token ? `Authorization: Basic ${Buffer.from(`${c.usuario ?? ''}:${c.token}`).toString('base64')}` : undefined;
  const dir = join(workDir, 'repo');
  mkdirSync(workDir, { recursive: true });
  const branch = c.branch || undefined;
  if (existsSync(join(dir, '.git'))) {
    await git(['remote', 'set-url', 'origin', c.url!], dir, c.token);
    await git(['fetch', '--depth', '1', 'origin', branch ?? 'HEAD'], dir, c.token, header);
    await git(['checkout', '--force', '--detach', 'FETCH_HEAD'], dir, c.token);
  } else {
    rmSync(dir, { recursive: true, force: true });
    await git(['clone', '--depth', '1', '--single-branch', '--no-tags', ...(branch ? ['--branch', branch] : []), c.url!, dir], workDir, c.token, header);
  }
  const commit = await git(['rev-parse', 'HEAD'], dir);
  return { dir, appDir: join(dir, c.pastaApp ?? ''), commit, branch, origem: c.url!.replace(/\/\/[^/@]*@/, '//') };
}

/** Lista de arquivos alterados entre dois commits (pipeline de PR, checkout completo). */
export async function changedFiles(dir: string, base: string, head: string): Promise<string[]> {
  const out = await git(['diff', '--name-only', `${base}...${head}`], dir).catch(() => git(['diff', '--name-only', base, head], dir));
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

/** Extrai a árvore de um commit numa pasta (para comparar antes e depois sem mexer no checkout). */
export async function exportTree(dir: string, ref: string, to: string): Promise<void> {
  if (!/^[\w./~^-]{1,120}$/.test(ref)) throw new AgentError('REPOSITORIO', `Referência inválida: ${ref}`);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const tar = join(to, '..', `${Date.now()}-${Math.random().toString(36).slice(2)}.tar`);
  await git(['archive', '--format=tar', '-o', tar, ref], dir);
  await run('tar', ['-xf', tar, '-C', to]);
  rmSync(tar, { force: true });
}
