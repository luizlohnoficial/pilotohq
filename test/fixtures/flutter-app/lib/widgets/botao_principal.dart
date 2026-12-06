import 'package:flutter/material.dart';

/// Botão padrão do design system do app.
class BotaoPrincipal extends StatelessWidget {
  const BotaoPrincipal({super.key, required this.label, required this.onPressed});
  final String label;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => FilledButton(onPressed: onPressed, child: Text(label));
}
