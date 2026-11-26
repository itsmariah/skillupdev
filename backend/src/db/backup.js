// Backup e restauração do banco em JSON, sem pg_dump: funciona igual no Neon e no PGlite.
//
// O backup leva todas as tabelas do esquema (menos schema_migrations), as colunas de cada uma
// e a lista de migrações aplicadas. A leitura acontece numa transação REPEATABLE READ (uma
// fotografia consistente) e com o fuso em UTC (datas sempre no mesmo formato).
//
// A restauração só aceita um banco com exatamente as mesmas migrações do backup (ou um banco
// vazio, em que ela aplica essas migrações antes). Apaga o conteúdo das tabelas e grava o do
// backup numa transação única: ou entra tudo, ou nada muda.
//
// Cifragem opcional (cifrarBackup/decifrarBackup): gzip + AES-256-GCM com chave derivada da
// senha por scrypt, para guardar o arquivo fora da máquina (ex.: GitHub Actions).
const crypto = require("crypto");
const zlib = require("zlib");

const { listMigrationFiles, runMigrations } = require("./migrate");

const BACKUP_FORMAT = "skillupdev-backup";
const ENCRYPTED_FORMAT = "skillupdev-backup-cifrado";
const BACKUP_VERSION = 1;
const SCRYPT_PARAMS = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

async function listTables(db) {
  const { rows } = await db.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
       AND table_name <> 'schema_migrations'
     ORDER BY table_name`,
  );
  return rows.map((row) => row.table_name);
}

async function listColumns(db, table) {
  const { rows } = await db.query(
    `SELECT column_name, is_identity FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = $1
     ORDER BY ordinal_position`,
    [table],
  );
  return rows.map((row) => ({ name: row.column_name, identity: row.is_identity === "YES" }));
}

async function listPrimaryKey(db, table) {
  const { rows } = await db.query(
    `SELECT a.attname AS name
     FROM pg_index i
     JOIN pg_class c ON c.oid = i.indrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey::int2[])
     WHERE n.nspname = current_schema() AND c.relname = $1 AND i.indisprimary
     ORDER BY array_position(i.indkey::int2[], a.attnum)`,
    [table],
  );
  return rows.map((row) => row.name);
}

async function listForeignKeys(db) {
  const { rows } = await db.query(
    `SELECT child.relname AS child, parent.relname AS parent
     FROM pg_constraint con
     JOIN pg_class child ON child.oid = con.conrelid
     JOIN pg_class parent ON parent.oid = con.confrelid
     JOIN pg_namespace n ON n.oid = con.connamespace
     WHERE con.contype = 'f' AND n.nspname = current_schema()`,
  );
  return rows;
}

// Ordem de gravação: cada tabela depois das que ela referencia (users antes de sessions etc.).
function sortByDependencies(tables, foreignKeys) {
  const pending = new Set(tables);
  const sorted = [];

  while (pending.size > 0) {
    const ready = [...pending].filter((table) =>
      foreignKeys.every(
        (fk) => fk.child !== table || fk.parent === table || !pending.has(fk.parent),
      ),
    );
    if (ready.length === 0) throw new Error("Dependência circular entre tabelas.");
    for (const table of ready.sort()) {
      sorted.push(table);
      pending.delete(table);
    }
  }

  return sorted;
}

async function readAppliedMigrations(db) {
  const { rows } = await db.query(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
       WHERE table_schema = current_schema() AND table_name = 'schema_migrations'
     ) AS present`,
  );
  if (!rows[0].present) return [];
  const result = await db.query("SELECT name FROM schema_migrations ORDER BY name");
  return result.rows.map((row) => row.name);
}

async function createBackup(client, { now = new Date() } = {}) {
  return client.transaction(async (tx) => {
    await tx.exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await tx.exec("SET LOCAL TIME ZONE 'UTC'");

    const migracoes = await readAppliedMigrations(tx);
    const tabelas = {};

    for (const table of await listTables(tx)) {
      const columns = await listColumns(tx, table);
      const primaryKey = await listPrimaryKey(tx, table);
      const orderBy = (primaryKey.length > 0 ? primaryKey : columns.map((c) => c.name))
        .map((name) => `t.${quoteIdent(name)}`)
        .join(", ");
      const { rows } = await tx.query(
        `SELECT coalesce(json_agg(t ORDER BY ${orderBy}), '[]'::json) AS linhas
         FROM ${quoteIdent(table)} t`,
      );
      tabelas[table] = { colunas: columns.map((c) => c.name), linhas: rows[0].linhas };
    }

    return {
      formato: BACKUP_FORMAT,
      versao: BACKUP_VERSION,
      criadoEm: now.toISOString(),
      migracoes,
      tabelas,
    };
  });
}

function assertBackupShape(backup) {
  if (backup?.formato === ENCRYPTED_FORMAT) {
    throw new Error("Backup cifrado: defina BACKUP_PASSPHRASE para abrir o arquivo.");
  }
  if (backup?.formato !== BACKUP_FORMAT || backup.versao !== BACKUP_VERSION) {
    throw new Error("Arquivo não é um backup do SkillUp Dev (formato ou versão desconhecidos).");
  }
  if (!Array.isArray(backup.migracoes) || typeof backup.tabelas !== "object") {
    throw new Error("Backup incompleto: faltam as migrações ou as tabelas.");
  }
}

const sameList = (a, b) => a.length === b.length && a.every((item, index) => item === b[index]);

// Grava o backup no banco. Sem allowNonEmpty, recusa um banco que já tenha usuários (para não
// apagar dados por engano). Devolve quantas linhas entraram em cada tabela.
async function restoreBackup(backup, client, { allowNonEmpty = false } = {}) {
  assertBackupShape(backup);

  const codeMigrations = new Set(listMigrationFiles());
  const unknown = backup.migracoes.filter((name) => !codeMigrations.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `O backup tem migrações que este código não conhece (${unknown.join(", ")}). ` +
        "Restaure com a versão do código em que o backup foi feito, ou uma mais nova.",
    );
  }

  let applied = await readAppliedMigrations(client);
  if (applied.length === 0) {
    await runMigrations(client, { only: backup.migracoes });
    applied = await readAppliedMigrations(client);
  }
  if (!sameList(applied, [...backup.migracoes].sort())) {
    throw new Error(
      "O banco de destino tem migrações diferentes das do backup. Restaure num banco vazio " +
        "ou num banco com as mesmas migrações " +
        `(backup: ${backup.migracoes.length}, destino: ${applied.length}).`,
    );
  }

  const tables = await listTables(client);
  const backupTables = Object.keys(backup.tabelas).sort();
  if (!sameList(tables, backupTables)) {
    throw new Error(
      `As tabelas do backup não batem com as do banco (backup: ${backupTables.join(", ")}; ` +
        `destino: ${tables.join(", ")}).`,
    );
  }

  for (const table of tables) {
    const columns = (await listColumns(client, table)).map((c) => c.name);
    if (!sameList(columns, backup.tabelas[table].colunas || [])) {
      throw new Error(`As colunas da tabela ${table} não batem com as do backup.`);
    }
  }

  if (!allowNonEmpty) {
    const { rows } = await client.query("SELECT count(*)::int AS total FROM users");
    if (rows[0].total > 0) {
      throw Object.assign(
        new Error(
          `O banco de destino já tem ${rows[0].total} usuário(s). ` +
            "Para substituir tudo pelo conteúdo do backup, confirme a substituição.",
        ),
        { code: "TARGET_NOT_EMPTY" },
      );
    }
  }

  const order = sortByDependencies(tables, await listForeignKeys(client));
  const report = {};

  await client.transaction(async (tx) => {
    await tx.exec(`TRUNCATE ${tables.map(quoteIdent).join(", ")} RESTART IDENTITY CASCADE`);

    for (const table of order) {
      const rows = backup.tabelas[table].linhas || [];
      report[table] = rows.length;
      if (rows.length === 0) continue;

      await tx.query(
        `INSERT INTO ${quoteIdent(table)} OVERRIDING SYSTEM VALUE
         SELECT * FROM json_populate_recordset(NULL::${quoteIdent(table)}, $1::json)`,
        [JSON.stringify(rows)],
      );

      // Colunas de identidade (ex.: ai_usage.id) continuam a contagem depois do maior id.
      for (const column of await listColumns(tx, table)) {
        if (!column.identity) continue;
        await tx.query(
          `SELECT setval(pg_get_serial_sequence($1, $2), max(${quoteIdent(column.name)}))
           FROM ${quoteIdent(table)}`,
          [quoteIdent(table), column.name],
        );
      }
    }
  });

  return report;
}

// Compara dois backups tabela a tabela (contagem e conteúdo). Usado para conferir uma
// restauração: backup → restaura em outro banco → novo backup → compara.
function compareBackups(expected, actual) {
  const names = [
    ...new Set([...Object.keys(expected.tabelas), ...Object.keys(actual.tabelas)]),
  ].sort();
  const tabelas = names.map((tabela) => {
    const a = expected.tabelas[tabela];
    const b = actual.tabelas[tabela];
    return {
      tabela,
      origem: a ? a.linhas.length : null,
      restaurado: b ? b.linhas.length : null,
      igual: Boolean(a && b) && JSON.stringify(a) === JSON.stringify(b),
    };
  });
  const migracoesIguais = sameList(expected.migracoes, actual.migracoes);

  return { ok: migracoesIguais && tabelas.every((t) => t.igual), migracoesIguais, tabelas };
}

// Prova de que o backup restaura: grava num PGlite em memória (com as migrações do próprio
// backup), lê de novo e compara com o original. Não toca em nenhum banco real.
async function verifyBackup(backup) {
  const { createPgliteClient } = require("./client");
  const scratch = createPgliteClient("memory://");
  try {
    await restoreBackup(backup, scratch);
    return compareBackups(backup, await createBackup(scratch, { now: new Date(backup.criadoEm) }));
  } finally {
    await scratch.close();
  }
}

function deriveKey(passphrase, salt) {
  if (!passphrase || String(passphrase).length < 12) {
    throw new Error("A senha do backup (BACKUP_PASSPHRASE) precisa ter 12 caracteres ou mais.");
  }
  return crypto.scryptSync(String(passphrase), salt, 32, SCRYPT_PARAMS);
}

function encryptBackup(backup, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(passphrase, salt), iv);
  const data = Buffer.concat([
    cipher.update(zlib.gzipSync(JSON.stringify(backup))),
    cipher.final(),
  ]);

  return {
    formato: ENCRYPTED_FORMAT,
    versao: BACKUP_VERSION,
    criadoEm: backup.criadoEm,
    cifra: "aes-256-gcm",
    kdf: { nome: "scrypt", N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p },
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    dados: data.toString("base64"),
  };
}

function decryptBackup(envelope, passphrase) {
  if (envelope?.formato !== ENCRYPTED_FORMAT) return envelope;

  const salt = Buffer.from(envelope.salt, "base64");
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    deriveKey(passphrase, salt),
    Buffer.from(envelope.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));

  let compressed;
  try {
    compressed = Buffer.concat([
      decipher.update(Buffer.from(envelope.dados, "base64")),
      decipher.final(),
    ]);
  } catch (error) {
    throw new Error("Não foi possível abrir o backup: senha errada ou arquivo alterado.", {
      cause: error,
    });
  }
  return JSON.parse(zlib.gunzipSync(compressed).toString("utf8"));
}

const isEncryptedBackup = (value) => value?.formato === ENCRYPTED_FORMAT;

function summarizeBackup(backup) {
  return Object.fromEntries(
    Object.entries(backup.tabelas).map(([table, { linhas }]) => [table, linhas.length]),
  );
}

module.exports = {
  BACKUP_FORMAT,
  createBackup,
  restoreBackup,
  compareBackups,
  verifyBackup,
  encryptBackup,
  decryptBackup,
  isEncryptedBackup,
  summarizeBackup,
  sortByDependencies,
};
