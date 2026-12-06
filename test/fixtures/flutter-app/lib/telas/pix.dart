import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

class PixPage extends StatelessWidget {
  const PixPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Área Pix')),
      body: Column(children: [
        ElevatedButton(key: const Key('pix_chave'), onPressed: () => context.goNamed('pix-chave'), child: const Text('Pagar com chave')),
        ElevatedButton(onPressed: () => context.push('/pix/qr'), child: const Text('Ler QR Code')),
        ElevatedButton(onPressed: () => context.push('/pix/chaves'), child: const Text('Minhas chaves')),
        TextButton(onPressed: () => context.pop(), child: const Text('Voltar')),
      ]),
    );
  }
}

class PixQrPage extends StatelessWidget {
  const PixQrPage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(appBar: AppBar(title: const Text('Ler QR Code')), body: const Center(child: Text('Aponte a câmera')));
}

class PixChavesPage extends StatelessWidget {
  const PixChavesPage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(appBar: AppBar(title: const Text('Minhas chaves')), body: const Text('teste@demo.coop'));
}

class PixChavePage extends StatelessWidget {
  const PixChavePage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Pagar com chave')),
      body: Column(children: [
        TextFormField(
          key: const Key('pix_campo_chave'),
          decoration: const InputDecoration(labelText: 'Chave Pix'),
          validator: (v) => (v == null || v.isEmpty) ? 'Informe a chave' : null,
        ),
        ElevatedButton(onPressed: () => context.push('/pix/valor'), child: const Text('Continuar')),
      ]),
    );
  }
}

class PixValorPage extends StatelessWidget {
  const PixValorPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Quanto você quer enviar?')),
      body: Column(children: [
        TextFormField(
          decoration: const InputDecoration(labelText: 'Valor'),
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          validator: (v) {
            if (v == null || v.isEmpty) return 'Informe o valor';
            if (double.tryParse(v.replaceAll(',', '.')) == 0) return 'O valor precisa ser maior que zero';
            return null;
          },
        ),
        ElevatedButton(onPressed: () => context.push('/pix/revisao'), child: const Text('Continuar')),
      ]),
    );
  }
}

class PixRevisaoPage extends StatelessWidget {
  const PixRevisaoPage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Revise o Pix')),
      body: Column(children: [
        FilledButton(key: const Key('pix_confirmar'), onPressed: () => context.go('/pix/comprovante'), child: const Text('Confirmar Pix')),
        TextButton(onPressed: () => context.pop(), child: const Text('Cancelar')),
      ]),
    );
  }
}

class ComprovantePage extends StatelessWidget {
  const ComprovantePage({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Comprovante')),
        body: TextButton(onPressed: () => context.go('/home'), child: const Text('Voltar ao início')),
      );
}
