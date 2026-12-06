import type { Section } from '../core/settings.js';
import { validateJourneys } from '../core/journeys.js';
import { validateRepoConfig, type CodeRepoConfig } from '../code/repo.js';

/** Validação das seções de configuração antes de gravar. Devolve a mensagem de erro ou null. */
export function validateSection(section: Section, v: unknown): string | null {
  const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  switch (section) {
    case 'alvos': {
      if (!obj(v)) return 'Alvos: envie um objeto { id: alvo }';
      for (const [id, t] of Object.entries(v)) {
        if (!/^[a-z0-9-]+$/.test(id)) return `Alvo "${id}": use letras minúsculas, números e hífen`;
        if (!obj(t) || !['appium', 'playwright'].includes(String(t.tipo))) return `Alvo "${id}": tipo deve ser appium ou playwright`;
        if (t.tipo === 'appium') {
          const a = t.appium as Record<string, unknown> | undefined;
          if (!a || !['android', 'ios'].includes(String(a.platform))) return `Alvo "${id}": plataforma deve ser android ou ios`;
          if (!a.appId) return `Alvo "${id}": informe o pacote/bundle do app`;
          if (!a.browserstack && !a.appiumUrl && !a.udid && a.platform === 'ios') return `Alvo "${id}": iPhone local precisa de UDID ou endereço do Appium`;
        } else {
          const p = t.playwright as Record<string, unknown> | undefined;
          if (!p?.url || !/^https?:\/\//.test(String(p.url))) return `Alvo "${id}": informe a URL do sistema web`;
        }
      }
      return null;
    }
    case 'codigo': {
      if (!obj(v)) return 'Código do app: envie um objeto';
      const e = validateRepoConfig(v as unknown as CodeRepoConfig);
      return e ? `Código do app: ${e}` : null;
    }
    case 'integracoes': {
      const bs = obj(v) ? (v.browserstack as Record<string, unknown> | undefined) : undefined;
      if (bs && (!bs.user || !bs.key)) return 'BrowserStack: informe usuário e chave';
      if (bs?.appiumVersion && !/^\d+\.\d+\.\d+$/.test(String(bs.appiumVersion))) return 'BrowserStack: a versão do Appium precisa ser exata (ex.: 2.19.0); "2.x" não é aceito';
      return null;
    }
    case 'ia': {
      if (!obj(v)) return 'IA: envie um objeto';
      const teto = v.teto as Record<string, unknown> | undefined;
      if (!teto || !(Number(teto.dailyUsd) >= 0) || !(Number(teto.monthlyUsd) >= 0)) return 'IA: informe os tetos diário e mensal';
      if (Number(teto.dailyUsd) > Number(teto.monthlyUsd)) return 'IA: o teto diário não pode passar do mensal';
      return null;
    }
    case 'seguranca': {
      if (!obj(v)) return 'Segurança: envie um objeto';
      for (const f of (v.fluxosLiberados as { id?: string; maxAmountBrl?: number }[] | undefined) ?? []) {
        if (!f.id) return 'Fluxo liberado sem id';
        if (!(Number(f.maxAmountBrl) > 0 && Number(f.maxAmountBrl) <= 10)) return 'Fluxo liberado precisa de valor máximo entre R$ 0,01 e R$ 10,00';
      }
      for (const r of [...((v.appsPermitidos as string[]) ?? []), ...((v.marcasProducao as string[]) ?? []), ...(v.acoesBloqueadasExtras ? [String(v.acoesBloqueadasExtras)] : [])]) {
        try { new RegExp(r); } catch { return `Expressão inválida: ${r}`; }
      }
      if (!((v.marcasProducao as string[] | undefined)?.length ?? 1)) return 'Mantenha ao menos uma marca de produção para o agente se recusar a rodar lá';
      return null;
    }
    case 'otp': {
      if (!obj(v)) return 'OTP: envie um objeto';
      if (!['http', 'redis', 'comando'].includes(String(v.tipo))) return 'OTP: tipo deve ser http, redis ou comando';
      if (v.tipo !== 'comando' && !v.url) return 'OTP: informe a URL';
      return null;
    }
    case 'massa':
      if (!obj(v) || Object.values(v).some((x) => typeof x !== 'string')) return 'Massa: pares nome → valor em texto';
      return null;
    case 'usuarios': {
      if (!Array.isArray(v)) return 'Usuários: envie uma lista';
      for (const u of v as { nome?: string; perfil?: string }[]) {
        if (!u.nome) return 'Usuário sem nome';
        if (!['leitor', 'qa', 'admin'].includes(String(u.perfil))) return `Perfil inválido para ${u.nome}`;
      }
      if (v.length && !(v as { perfil: string }[]).some((u) => u.perfil === 'admin')) return 'Mantenha ao menos um administrador';
      return null;
    }
    case 'jornadas':
      return validateJourneys(v);
    case 'custos':
      if (!obj(v)) return 'Custos: envie um objeto';
      return null;
    default:
      return null;
  }
}
