// Atualiza docs/capturas de forma intencional, a partir do que os testes de interface
// gravaram em test-results. Os testes nunca escrevem em docs/: só este comando, quando
// alguém decide renovar as imagens da documentação.
//
//   npm run test:e2e        (gera test-results/capturas e test-results/telas)
//   npm run capturas:atualizar
//
// Todas as capturas usam dados fictícios gerados pelos próprios testes.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const destino = resolve(raiz, 'docs/capturas');

/** [origem em test-results, nome em docs/capturas] */
const LISTA = [
  ['capturas/comparativo.png', 'comparativo-cotacoes.png'],
  ['capturas/comparativo-pendencias.png', 'comparativo-pendencias.png'],
  ['capturas/pedidos-lista.png', 'pedidos-lista.png'],
  ['capturas/pedido-recebido.png', 'pedido-recebido.png'],
  ['capturas/pedido-estorno.png', 'pedido-estorno.png'],
  ['capturas/documento-a-pagar.png', 'documento-a-pagar.png'],
  ['capturas/painel-financeiro.png', 'painel-financeiro.png'],
  ['capturas/contrato-rascunho.png', 'contrato-rascunho.png'],
  ['capturas/contrato-acompanhamento.png', 'contrato-acompanhamento.png'],
  ['capturas/contrato-rascunhos-cancelados.png', 'contrato-rascunhos-cancelados.png'],
  ['capturas/documento-da-medicao.png', 'documento-da-medicao.png'],
  ['capturas/venda-rascunho.png', 'venda-rascunho.png'],
  ['capturas/venda-confirmada.png', 'venda-confirmada.png'],
  ['capturas/unidade-liberada.png', 'unidade-liberada.png'],
  ['capturas/unidades-acompanhamento.png', 'unidades-acompanhamento.png'],
  ['capturas/equipe-admin.png', 'equipe-administrador.png'],
  ['capturas/equipe-membro.png', 'equipe-membro.png'],
  ['telas/dark-celular-venda.png', 'tema-escuro-celular-venda.png'],
  ['telas/dark-desktop-contrato.png', 'tema-escuro-desktop-contrato.png'],
  ['telas/light-tablet-unidades.png', 'tablet-unidades.png'],
];

const faltando = LISTA.filter(([origem]) => !existsSync(resolve(raiz, 'test-results', origem)));
if (faltando.length > 0) {
  console.error('Capturas ausentes em test-results (rode "npm run test:e2e" antes):');
  for (const [origem] of faltando) console.error(`  - ${origem}`);
  process.exit(1);
}
mkdirSync(destino, { recursive: true });
for (const [origem, nome] of LISTA) copyFileSync(resolve(raiz, 'test-results', origem), resolve(destino, nome));
console.log(`${LISTA.length} capturas copiadas para docs/capturas.`);
