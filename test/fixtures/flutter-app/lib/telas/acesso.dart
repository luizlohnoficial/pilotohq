import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_gen/gen_l10n/app_localizations.dart';
import 'package:go_router/go_router.dart';
import 'package:mask_text_input_formatter/mask_text_input_formatter.dart';
import '../app/rotas.dart';
import '../widgets/botao_principal.dart';

class BoasVindasPage extends StatelessWidget {
  const BoasVindasPage({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      body: Column(children: [
        const Text('Bem-vindo à Cooperativa Demo'),
        Semantics(
          identifier: 'boas_vindas_entrar',
          child: BotaoPrincipal(label: l10n.entrar, onPressed: () => context.push(Rotas.cpf)),
        ),
        OutlinedButton(
          key: const Key('abrir_conta'),
          onPressed: () => context.push(Rotas.abrirConta),
          child: Text(l10n.abrirConta),
        ),
        // context.go('/nao-existe');  <- comentário: não é navegação
      ]),
    );
  }
}

class AbrirContaPage extends StatelessWidget {
  const AbrirContaPage({super.key});

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Abrir conta')),
        body: Column(children: [
          const Text('Fluxo fora do escopo.'),
          TextButton(onPressed: () => context.pop(), child: const Text('Voltar')),
        ]),
      );
}

class CpfPage extends StatefulWidget {
  const CpfPage({super.key});

  @override
  State<CpfPage> createState() => _CpfPageState();
}

class _CpfPageState extends State<CpfPage> {
  final _form = GlobalKey<FormState>();
  final _mascara = MaskTextInputFormatter(mask: '###.###.###-##');

  String? _validarCpf(String? v) {
    if (v == null || v.isEmpty) return AppLocalizations.of(context)!.informeCpf;
    if (v.length < 14) return 'CPF inválido';
    return null;
  }

  void _continuar() {
    if (_form.currentState!.validate()) context.push(Rotas.senha);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Acesse sua conta')),
      body: Form(
        key: _form,
        child: Column(children: [
          TextFormField(
            key: const ValueKey('campo_cpf'),
            decoration: const InputDecoration(labelText: 'CPF'),
            keyboardType: TextInputType.number,
            inputFormatters: [_mascara],
            validator: _validarCpf,
          ),
          ElevatedButton(onPressed: _continuar, child: Text(AppLocalizations.of(context)!.continuar)),
        ]),
      ),
    );
  }
}

class SenhaPage extends StatelessWidget {
  const SenhaPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Digite sua senha')),
      body: Column(children: [
        for (final d in const ['1', '2', '3']) TextButton(onPressed: () {}, child: Text(d)),
        TextButton(key: const Key('senha_apagar'), onPressed: () {}, child: const Text('Apagar')),
        BotaoPrincipal(label: 'Entrar', onPressed: () => context.push(Rotas.otp)),
      ]),
    );
  }
}

class OtpPage extends StatelessWidget {
  const OtpPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Código de verificação')),
      body: Column(children: [
        TextField(
          key: const Key('campo_otp'),
          decoration: const InputDecoration(labelText: 'Código'),
          maxLength: 6,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly],
        ),
        ElevatedButton(onPressed: () => context.go(Rotas.biometria), child: const Text('Validar')),
      ]),
    );
  }
}

class BiometriaPage extends StatelessWidget {
  const BiometriaPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Ativar biometria?')),
      body: Column(children: [
        FilledButton(onPressed: () => context.go(Rotas.home), child: const Text('Ativar')),
        TextButton(onPressed: () => context.goNamed('home'), child: const Text('Agora não')),
      ]),
    );
  }
}
