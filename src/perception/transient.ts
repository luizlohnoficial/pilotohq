import type { Action, Snapshot } from '../core/types.js';

/**
 * Estados transitórios tratados por regra, sem IA (AGT-203, G3):
 * carregando, diálogos do sistema operacional, diálogos conhecidos do app.
 */

export interface DialogRule {
  name: string;
  /** Casa com o título ou com qualquer rótulo da tela. */
  when: RegExp;
  /** Rótulo do botão a tocar. */
  tap: RegExp;
}

export interface TransientConfig {
  systemApps: string[];
  dismissLabels: RegExp;
  loadingLabels: RegExp;
  dialogs: DialogRule[];
}

export const DEFAULT_TRANSIENT: TransientConfig = {
  systemApps: [
    'com.android.permissioncontroller', 'com.google.android.permissioncontroller',
    'com.android.systemui', 'android', 'com.apple.springboard',
  ],
  dismissLabels: /^(não permitir|nao permitir|negar|recusar|agora não|agora nao|depois|cancelar|fechar|don't allow|deny|not now|ok)$/i,
  loadingLabels: /carregando|aguarde|processando|loading/i,
  dialogs: [
    { name: 'biometria', when: /biometria|digital|face id/i, tap: /agora não|agora nao|depois|pular/i },
    { name: 'novidades', when: /novidades|o que há de novo|conheça/i, tap: /fechar|entendi|pular|ok/i },
    { name: 'avaliacao', when: /avalie|avaliar o app/i, tap: /agora não|depois|fechar/i },
    { name: 'atualizacao_opcional', when: /nova versão disponível/i, tap: /depois|agora não/i },
  ],
};

export type TransientVerdict =
  | { kind: 'none' }
  | { kind: 'wait'; reason: string }
  | { kind: 'act'; reason: string; action: Action };

export function checkTransient(snap: Snapshot, cfg: TransientConfig = DEFAULT_TRANSIENT): TransientVerdict {
  const actionable = snap.elements.filter((e) => e.clickable || e.editable);
  const findTap = (re: RegExp) => actionable.find((e) => re.test(e.label));

  if (snap.app && cfg.systemApps.includes(snap.app)) {
    const btn = findTap(cfg.dismissLabels) ?? actionable[0];
    if (btn) return { kind: 'act', reason: `diálogo do sistema (${snap.app})`, action: { kind: 'tap', elementKey: btn.key, selector: btn.selector, label: btn.label } };
    return { kind: 'wait', reason: 'diálogo do sistema sem botão' };
  }

  const loading = snap.elements.some((e) => e.role === 'progressbar' || (!e.clickable && cfg.loadingLabels.test(e.label)));
  if (loading && actionable.length === 0) return { kind: 'wait', reason: 'carregando' };
  if (snap.elements.length === 0) return { kind: 'wait', reason: 'tela vazia (splash ou transição)' };

  // Diálogo do app = poucos acionáveis. Evita confundir "Conta digital" na home com o diálogo de biometria.
  if (actionable.length > 3) return { kind: 'none' };
  const text = [snap.title, ...snap.elements.map((e) => e.label)].join(' | ');
  for (const d of cfg.dialogs) {
    if (!d.when.test(text)) continue;
    const btn = findTap(d.tap);
    if (btn) return { kind: 'act', reason: `diálogo do app: ${d.name}`, action: { kind: 'tap', elementKey: btn.key, selector: btn.selector, label: btn.label } };
  }
  return { kind: 'none' };
}
