import 'dart:io' show Platform;
import 'package:flutter/material.dart';
import 'package:flutter_gen/gen_l10n/app_localizations.dart';
import 'package:go_router/go_router.dart';
import '../app/rotas.dart';

class HomePage extends StatelessWidget {
  const HomePage({super.key});

  @override
  Widget build(BuildContext context) {
    const nome = 'Maria Silva';
    return Scaffold(
      appBar: AppBar(title: Text('Olá, $nome')),
      body: ListView(children: [
        ElevatedButton(key: const Key('home_pix'), onPressed: () => context.pushNamed('pix'), child: const Text('Pix')),
        ElevatedButton(key: const Key('home_cartoes'), onPressed: () => context.push('/cartoes'), child: const Text('Cartões')),
        ElevatedButton(key: const Key('home_extrato'), onPressed: () => context.push(Rotas.extrato), child: const Text('Extrato')),
        ElevatedButton(onPressed: () => context.push(Rotas.investimentos), child: const Text('Investimentos')),
        ElevatedButton(onPressed: () => context.push(Rotas.seguros), child: const Text('Seguros')),
        if (Platform.isIOS)
          ListTile(
            title: const Text('Carteira digital'),
            onTap: () => context.push(Rotas.carteira),
          ),
        TextButton(onPressed: () => context.go(Rotas.boasVindas), child: const Text('Sair')),
      ]),
    );
  }
}
