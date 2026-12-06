import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

class CartoesPage extends StatelessWidget {
  const CartoesPage({super.key});

  @override
  Widget build(BuildContext context) {
    const finais = ['8258', '1234'];
    return Scaffold(
      appBar: AppBar(title: const Text('Seus cartões')),
      body: Column(children: [
        for (final f in finais)
          ListTile(title: Text('Cartão final $f'), onTap: () => context.push('/cartoes/$f')),
      ]),
    );
  }
}

class CartaoPage extends StatelessWidget {
  const CartaoPage({super.key, required this.id});
  final String id;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Detalhes do cartão')),
      body: Column(children: [
        Text('Final $id'),
        ElevatedButton(onPressed: () => context.push('/cartoes/$id/fatura'), child: const Text('Ver fatura')),
        OutlinedButton(key: const Key('cartao_bloquear'), onPressed: () {}, child: const Text('Bloquear cartão')),
      ]),
    );
  }
}

class FaturaPage extends StatelessWidget {
  const FaturaPage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(appBar: AppBar(title: const Text('Fatura atual')), body: const Text('Vencimento'));
}
