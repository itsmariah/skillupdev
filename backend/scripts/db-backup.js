// Backup do banco (todas as tabelas → um arquivo JSON) seguido da conferência: o arquivo é
// restaurado num PGlite em memória e comparado com o original. Se a conferência falhar, o
// arquivo fica salvo, mas o script termina com erro.
//
// Uso:
//   npm run db:backup                         banco de DATABASE_URL → backend/data/backups/
//   npm run db:backup -- --saida arquivo.json caminho do arquivo
//   npm run db:backup -- --local              banco PGlite local (pare o servidor antes)
//   npm run db:backup -- --sem-conferir       pula a conferência
//
// Com BACKUP_PASSPHRASE definida, o arquivo sai cifrado (AES-256-GCM). Sem ela, sai em texto:
// tem dados pessoais e hashes de senha, então não versionar nem compartilhar.
const fs = require("fs");
const path = require("path");

const { parseArgs, describeTarget } = require("./lib/db-cli");

async function main() {
  const args = parseArgs(process.argv.slice(2), {
    flags: ["local", "sem-conferir"],
    values: ["saida"],
  });
  const db = require("../src/db");
  const { DATABASE_URL } = require("../src/config");
  const {
    createBackup,
    verifyBackup,
    encryptBackup,
    summarizeBackup,
  } = require("../src/db/backup");

  if (!DATABASE_URL && !args.local) {
    throw new Error(
      "Defina DATABASE_URL com o banco de origem. Para o PGlite local, use --local " +
        "(com o servidor parado: dois processos abrindo a mesma pasta corrompem os dados).",
    );
  }

  const passphrase = process.env.BACKUP_PASSPHRASE;
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outputPath = args.saida
    ? path.resolve(args.saida)
    : path.join(
        __dirname,
        "..",
        "data",
        "backups",
        `backup-${timestamp}${passphrase ? "-cifrado" : ""}.json`,
      );

  console.log(`Origem: ${describeTarget(DATABASE_URL)}`);
  const backup = await createBackup(db.getClient());
  await db.closeClient();

  const content = passphrase ? encryptBackup(backup, passphrase) : backup;
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(content)}\n`, { encoding: "utf8", mode: 0o600 });

  console.log(`Backup salvo${passphrase ? " (cifrado)" : ""}: ${outputPath}`);
  console.log(`Migrações: ${backup.migracoes.length}`);
  console.table(summarizeBackup(backup));

  if (args["sem-conferir"]) {
    console.log("Conferência pulada (--sem-conferir).");
    return;
  }

  const result = await verifyBackup(backup);
  if (!result.ok) {
    console.table(result.tabelas.filter((t) => !t.igual));
    throw new Error("A conferência falhou: o backup restaurado não bate com o original.");
  }
  console.log("Conferência OK: o backup restaura num banco vazio e o conteúdo bate.");
}

main().catch((error) => {
  console.error("Falha no backup:", error.message);
  process.exitCode = 1;
});
