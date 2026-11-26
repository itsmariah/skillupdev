// Restauração de um backup de `npm run db:backup` no banco de DATABASE_URL.
//
// Uso:
//   npm run db:restore -- arquivo.json                banco vazio (ou sem usuários)
//   npm run db:restore -- arquivo.json --substituir --confirmar <host>
//                                                     apaga o conteúdo atual e grava o do backup
//                                                     (<host> é o do DATABASE_URL, ou "local")
//   npm run db:restore -- arquivo.json --local        PGlite local (pare o servidor antes)
//
// Passos: abre o arquivo (BACKUP_PASSPHRASE se for cifrado), confere que ele restaura num banco
// em memória, grava no destino numa transação única e confere o destino contra o arquivo.
// Depois, reinicie o servidor: os catálogos de desafios e badges ficam em memória.
const fs = require("fs");
const path = require("path");

const { parseArgs, describeTarget, targetHost } = require("./lib/db-cli");

async function main() {
  const args = parseArgs(process.argv.slice(2), {
    flags: ["local", "substituir"],
    values: ["confirmar"],
  });
  const sourcePath = args._[0];
  if (!sourcePath) {
    throw new Error("Informe o arquivo. Ex.: npm run db:restore -- backend/data/backups/x.json");
  }

  const db = require("../src/db");
  const { DATABASE_URL } = require("../src/config");
  const {
    restoreBackup,
    createBackup,
    compareBackups,
    verifyBackup,
    decryptBackup,
    isEncryptedBackup,
    summarizeBackup,
  } = require("../src/db/backup");

  if (!DATABASE_URL && !args.local) {
    throw new Error("Defina DATABASE_URL com o banco de destino (ou use --local para o PGlite).");
  }

  // Substituir apaga o banco inteiro: exige repetir o host, para não acertar produção por engano
  // (o backend/.env pode estar apontando para ela).
  if (args.substituir) {
    const host = DATABASE_URL ? targetHost(DATABASE_URL) : "local";
    if (args.confirmar !== host) {
      throw new Error(
        `--substituir apaga todo o conteúdo do destino. Para confirmar, repita o host: ` +
          `--confirmar ${host}`,
      );
    }
  }

  const raw = JSON.parse(fs.readFileSync(path.resolve(sourcePath), "utf8"));
  if (isEncryptedBackup(raw) && !process.env.BACKUP_PASSPHRASE) {
    throw new Error("Backup cifrado: defina BACKUP_PASSPHRASE com a senha usada no backup.");
  }
  const backup = decryptBackup(raw, process.env.BACKUP_PASSPHRASE);

  console.log(`Arquivo: ${path.resolve(sourcePath)} (feito em ${backup.criadoEm})`);
  console.log(`Destino: ${describeTarget(DATABASE_URL)}`);
  console.table(summarizeBackup(backup));

  const check = await verifyBackup(backup);
  if (!check.ok) {
    throw new Error("O arquivo não passou na conferência em memória. Nada foi gravado.");
  }

  const client = db.getClient();
  try {
    await restoreBackup(backup, client, { allowNonEmpty: args.substituir });
    const result = compareBackups(backup, await createBackup(client));
    if (!result.ok) {
      console.table(result.tabelas.filter((t) => !t.igual));
      throw new Error("Gravado, mas o destino não bate com o arquivo. Confira as tabelas acima.");
    }
  } finally {
    await db.closeClient();
  }

  console.log("Restauração concluída e conferida. Reinicie o servidor que usa este banco.");
}

main().catch((error) => {
  const hint =
    error.code === "TARGET_NOT_EMPTY" ? " Use --substituir --confirmar <host do banco>." : "";
  console.error("Falha na restauração:", error.message + hint);
  process.exitCode = 1;
});
