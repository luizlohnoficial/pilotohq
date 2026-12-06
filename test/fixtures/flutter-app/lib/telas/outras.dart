import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

class ExtratoPage extends StatelessWidget {
  const ExtratoPage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(appBar: AppBar(title: const Text('Extrato')), body: const Text('Mês atual'));
}

class InvestimentosPage extends StatelessWidget {
  const InvestimentosPage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(appBar: AppBar(title: const Text('Investimentos')), body: const Text('Carteira'));
}

/// Tela nova: ainda não publicada no build de homologação.
class SegurosPage extends StatelessWidget {
  const SegurosPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Seguros')),
      body: Column(children: [
        const Text('Proteja o que importa'),
        ElevatedButton(onPressed: () {}, child: const Text('Simular seguro')),
      ]),
    );
  }
}

/// Só existe no iOS (Apple Wallet).
class CarteiraPage extends StatelessWidget {
  const CarteiraPage({super.key});

  @override
  Widget build(BuildContext context) {
    return CupertinoPageScaffold(
      navigationBar: const CupertinoNavigationBar(middle: Text('Carteira digital')),
      child: CupertinoButton(onPressed: () => context.pop(), child: const Text('Adicionar à Wallet')),
    );
  }
}
