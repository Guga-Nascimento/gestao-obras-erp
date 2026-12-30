import pg from 'pg';

/** Antes dos testes: aplica as migrações no banco de testes e limpa os dados. */
export default async function prepararBanco(): Promise<void> {
  process.env.DB_NAME = 'gestao_obras_test';
  const { config } = await import('../src/config');
  if (config.bancoNome !== 'gestao_obras_test') {
    throw new Error('Os testes só podem rodar no banco gestao_obras_test.');
  }
  const { migrar } = await import('../src/db/migrate');
  await migrar();

  const cliente = new pg.Client({ connectionString: config.urlMigrador() });
  await cliente.connect();
  try {
    await cliente.query(
      'TRUNCATE obra, membro, empresa, auth_session, auth_account, auth_verification, auth_user, token_usado CASCADE',
    );
  } finally {
    await cliente.end();
  }
}
