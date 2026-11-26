// Aplica, em ordem, os arquivos de migrations/ que ainda não foram aplicados.
// Cada migração roda numa transação e fica registrada em schema_migrations.
const fs = require("fs");
const path = require("path");
const { logger } = require("../lib/logger");

const MIGRATIONS_DIR = path.join(__dirname, "migrations");

function listMigrationFiles() {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

// only (opcional): aplica só as migrações dessa lista. Serve para recriar o esquema exato de um
// backup feito com uma versão anterior do código (ver db/backup.js).
async function runMigrations(client, { only = null } = {}) {
  await client.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name        text PRIMARY KEY,
      applied_at  timestamptz NOT NULL DEFAULT now()
    );
  `);

  const { rows } = await client.query("SELECT name FROM schema_migrations");
  const applied = new Set(rows.map((row) => row.name));
  const allowed = only ? new Set(only) : null;
  const pending = listMigrationFiles().filter(
    (file) => !applied.has(file) && (!allowed || allowed.has(file)),
  );

  for (const file of pending) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");

    await client.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
    });

    logger.info("Migração aplicada.", { migration: file });
  }

  return pending;
}

module.exports = {
  listMigrationFiles,
  runMigrations,
};
