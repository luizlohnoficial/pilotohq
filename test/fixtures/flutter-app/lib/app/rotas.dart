import 'package:go_router/go_router.dart';
import '../telas/acesso.dart';
import '../telas/home.dart';
import '../telas/pix.dart';
import '../telas/cartoes.dart';
import '../telas/outras.dart';

/// Caminhos do app. Mudou aqui, o agente remapeia as telas afetadas.
class Rotas {
  static const boasVindas = '/';
  static const abrirConta = '/abrir-conta';
  static const cpf = '/cpf';
  static const senha = '/senha';
  static const otp = '/otp';
  static const biometria = '/biometria';
  static const home = '/home';
  static const extrato = '/extrato';
  static const investimentos = '/investimentos';
  static const seguros = '/seguros';
  static const carteira = '/carteira';
}

final router = GoRouter(
  initialLocation: Rotas.boasVindas,
  routes: [
    GoRoute(path: Rotas.boasVindas, builder: (context, state) => const BoasVindasPage()),
    GoRoute(path: Rotas.abrirConta, builder: (context, state) => const AbrirContaPage()),
    GoRoute(path: Rotas.cpf, builder: (context, state) => const CpfPage()),
    GoRoute(path: Rotas.senha, builder: (context, state) => const SenhaPage()),
    GoRoute(path: Rotas.otp, builder: (context, state) => const OtpPage()),
    GoRoute(path: Rotas.biometria, builder: (context, state) => const BiometriaPage()),
    GoRoute(path: Rotas.home, name: 'home', builder: (context, state) => const HomePage()),
    GoRoute(
      path: '/pix',
      name: 'pix',
      builder: (context, state) => const PixPage(),
      routes: [
        GoRoute(path: 'qr', builder: (context, state) => const PixQrPage()),
        GoRoute(path: 'chaves', builder: (context, state) => const PixChavesPage()),
        GoRoute(path: 'chave', name: 'pix-chave', builder: (context, state) => const PixChavePage()),
        GoRoute(path: 'valor', builder: (context, state) => const PixValorPage()),
        GoRoute(path: 'revisao', builder: (context, state) => const PixRevisaoPage()),
        GoRoute(path: 'comprovante', builder: (context, state) => const ComprovantePage()),
      ],
    ),
    GoRoute(
      path: '/cartoes',
      builder: (context, state) => const CartoesPage(),
      routes: [
        GoRoute(path: ':id', builder: (context, state) => CartaoPage(id: state.pathParameters['id']!)),
        GoRoute(path: ':id/fatura', builder: (context, state) => const FaturaPage()),
      ],
    ),
    GoRoute(path: Rotas.extrato, builder: (context, state) => const ExtratoPage()),
    GoRoute(path: Rotas.investimentos, builder: (context, state) => const InvestimentosPage()),
    GoRoute(path: Rotas.seguros, builder: (context, state) => const SegurosPage()),
    GoRoute(path: Rotas.carteira, builder: (context, state) => const CarteiraPage()),
    // rota antiga, sem tela: o agente lista em "rotas sem tela"
    GoRoute(path: '/emprestimos', redirect: (context, state) => Rotas.home),
  ],
);
