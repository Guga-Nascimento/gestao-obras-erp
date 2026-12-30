// Inicia API e interface em paralelo para desenvolvimento local.
import { spawn } from 'node:child_process';

const processos = [
  ['api', 'npm run dev -w @gestao-obras/api'],
  ['web', 'npm run dev -w @gestao-obras/web'],
].map(([nome, comando]) => {
  const filho = spawn(comando, { stdio: 'inherit', shell: true });
  filho.on('exit', (codigo) => {
    console.log(`[${nome}] encerrado (código ${codigo ?? 'sinal'}).`);
    encerrar(codigo ?? 0);
  });
  return filho;
});

let encerrando = false;
function encerrar(codigo) {
  if (encerrando) return;
  encerrando = true;
  for (const p of processos) p.kill();
  process.exit(codigo);
}

process.on('SIGINT', () => encerrar(0));
process.on('SIGTERM', () => encerrar(0));
