import type { Action, Snapshot } from '../core/types.js';
import { AgentError } from '../core/types.js';
import type { Screen } from '../map/store.js';

/**
 * Política de segurança (AGT-107, 205, 507; G5, G6).
 * Regra geral: na dúvida, bloqueia. Só fluxos liberados concluem transações, e só até o valor mínimo.
 */

export interface AllowedFlow {
  id: string;
  description: string;
  maxAmountBrl: number;
}

export interface SafetyConfig {
  /** Verbos que concluem algo irreversível. Valem em qualquer tela. */
  blockedLabels: RegExp;
  /** Verbos ambíguos ("Pagar", "Transferir"): na home só navegam; numa tela de revisão concluem. */
  weakBlockedLabels: RegExp;
  /** Títulos/textos que indicam tela de revisão ou confirmação. */
  confirmScreenText: RegExp;
  /** Ações evitadas pelo crawler e pela exploração (não são perigosas, mas atrapalham). */
  avoidLabels: RegExp;
  /** Mensagens de senha recusada: com uma delas na tela, o agente não digita a senha de novo. */
  loginFailedText: RegExp;
  /** Marcas de produção: se aparecerem, o agente aborta. */
  productionMarkers: RegExp[];
  /** Apps/hosts aceitos (homologação). */
  allowedApps: RegExp[];
  allowedFlows: AllowedFlow[];
}

export const DEFAULT_SAFETY: SafetyConfig = {
  blockedLabels: /^(confirmar|confirmar pix|confirmar pagamento|confirmar transferência|pagar agora|transferir agora|enviar pix|finalizar|contratar|assinar contrato|resgatar agora|investir agora|cancelar cartão|bloquear cartão|excluir conta|encerrar conta|solicitar empréstimo|efetivar)\b/i,
  weakBlockedLabels: /^(pagar|transferir|enviar|investir|resgatar|aplicar|contratar|concluir|continuar)$/i,
  confirmScreenText: /revis[ae]|confirme|confira os dados|resumo da (transação|operação)/i,
  avoidLabels: /^(sair|sair do app|logout|desconectar|esqueci (a|minha) senha|ajuda|chat|ligar|compartilhar|baixar|abrir conta)\b/i,
  loginFailedText: /senha (incorreta|inv[aá]lida|errada|n[aã]o confere)|(usu[aá]rio|cpf|login) ou senha (incorret|inv[aá]lid)|tentativas? restantes?|(acesso|senha|usu[aá]rio) bloquead/i,
  productionMarkers: [/^ailos\.coop\.br$/i, /^app\.ailos\.coop\.br$/i, /^br\.coop\.ailos(\.app)?$/i],
  // Por segmento do host/pacote ("app-hml.x", "br.coop.ailos.hml"), não por pedaço: "qa" não aceita "aquarela.com".
  allowedApps: [/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i, /(^|[.\-_])(homolog\w*|hml\d*|stag(e|ing)\d*|qa\d*|demo\d*)([.\-_:]|$)/i],
  allowedFlows: [],
};

export interface SafetyContext {
  mode: 'mapear' | 'explorar' | 'objetivo' | 'conferir_csv';
  flowId?: string;
  amountBrl?: number;
}

export type Verdict = { allow: true } | { allow: false; reason: string; stop: boolean };

export class SafetyPolicy {
  constructor(public cfg: SafetyConfig = DEFAULT_SAFETY) {}

  /**
   * Aborta se o app/host não for de homologação (AGT-107). Na dúvida, aborta: sem saber o app, não começa.
   * `inicial: false` é a conferência de cada leitura no meio da execução: aí só a marca de produção aborta,
   * porque diálogos do sistema (permissões) e páginas de terceiros aparecem com outro pacote ou host.
   */
  assertEnvironment(app: string | undefined, opts: { inicial?: boolean } = {}) {
    const inicial = opts.inicial ?? true;
    if (!app) {
      if (inicial) throw new AgentError('AMBIENTE', 'Não deu para ler o pacote ou o host do app; sem isso o agente não confirma que está em homologação.');
      return;
    }
    if (this.cfg.productionMarkers.some((r) => r.test(app))) throw new AgentError('PRODUCAO', `Ambiente de produção detectado (${app}). O agente só roda em homologação.`);
    if (inicial && !this.cfg.allowedApps.some((r) => r.test(app))) throw new AgentError('AMBIENTE', `App/host fora da lista de homologação: ${app}`);
  }

  flow(id?: string): AllowedFlow | undefined {
    return id ? this.cfg.allowedFlows.find((f) => f.id === id) : undefined;
  }

  /** Decide se uma ação pode ser executada nesta tela. */
  check(action: Action, snap: Snapshot, screen: Screen | undefined, ctx: SafetyContext): Verdict {
    if (action.kind === 'back' || action.kind === 'scroll' || action.kind === 'wait') return { allow: true };
    const element = screen?.elements.find((e) => e.id === action.elementKey);
    const label = (action.label ?? element?.label ?? snap.elements.find((e) => e.key === action.elementKey)?.label ?? '').trim();

    if (element?.blocked) return { allow: false, reason: `elemento marcado como bloqueado: "${label}"`, stop: false };
    const isConfirmScreen = (screen?.tags.includes('confirmacao_transacao') ?? false) || this.isConfirmText(snap);
    const isBlockedVerb = this.cfg.blockedLabels.test(label) || (isConfirmScreen && this.cfg.weakBlockedLabels.test(label));

    if (isBlockedVerb || (isConfirmScreen && action.kind === 'tap' && !/voltar|cancelar|editar|alterar/i.test(label))) {
      const flow = this.flow(ctx.flowId);
      if (ctx.mode === 'objetivo' && flow) {
        if (ctx.amountBrl !== undefined && ctx.amountBrl > flow.maxAmountBrl) {
          return { allow: false, reason: `valor R$ ${ctx.amountBrl.toFixed(2)} acima do máximo do fluxo liberado (${flow.maxAmountBrl.toFixed(2)})`, stop: true };
        }
        return { allow: true };
      }
      return { allow: false, reason: `ação que conclui transação: "${label}"${isConfirmScreen ? ' (tela de confirmação)' : ''}`, stop: ctx.mode === 'objetivo' };
    }
    // Na tela de senha, o agente só entra com a senha da massa: apagar dígitos ou tocar no teclado ao acaso
    // envia uma senha errada e gasta tentativas do usuário de teste.
    if ((ctx.mode === 'mapear' || ctx.mode === 'explorar') && this.isPasswordScreen(snap) && /^(apagar|limpar|corrigir|backspace|⌫|\d)$/i.test(label)) {
      return { allow: false, reason: `na tela de senha o agente não edita a senha: "${label}"`, stop: false };
    }
    if ((ctx.mode === 'mapear' || ctx.mode === 'explorar') && this.cfg.avoidLabels.test(label)) {
      return { allow: false, reason: `ação evitada na exploração: "${label}"`, stop: false };
    }
    return { allow: true };
  }

  /** A tela mostra que a última senha foi recusada? */
  loginRecusado(snap: Snapshot): boolean {
    return this.cfg.loginFailedText.test(snap.title) || snap.elements.some((e) => this.cfg.loginFailedText.test(e.label));
  }

  private isPasswordScreen(snap: Snapshot): boolean {
    return /senha|password/i.test(snap.title) || snap.elements.some((e) => e.heading && /senha|password/i.test(e.label));
  }

  private isConfirmText(snap: Snapshot): boolean {
    return this.cfg.confirmScreenText.test(snap.title) || snap.elements.some((e) => e.heading && this.cfg.confirmScreenText.test(e.label));
  }

  /** O crawler marca a tela como de confirmação quando ela tem um botão de verbo bloqueado ou texto de revisão. */
  looksLikeConfirmation(snap: Snapshot): boolean {
    // Texto de revisão, ou botão de verbo bloqueado junto de um valor em reais (resumo da transação).
    // "Bloquear cartão" numa tela de detalhes não torna a tela inteira uma confirmação: só o botão fica bloqueado.
    const showsAmount = snap.elements.some((e) => /R\$ <valor>/.test(e.shape));
    return this.isConfirmText(snap) || (showsAmount && snap.elements.some((e) => e.clickable && this.cfg.blockedLabels.test(e.label)));
  }
}
