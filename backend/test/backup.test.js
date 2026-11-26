// Backup → restauração → conferência, com PGlite em memória (origem e destinos).
Object.assign(process.env, { NODE_ENV: "test", DATABASE_URL: "", PGLITE_DATA_DIR: "memory://" });

const test = require("node:test");
const assert = require("node:assert/strict");

const db = require("../src/db");
const { createPgliteClient } = require("../src/db/client");
const { runMigrations } = require("../src/db/migrate");
const {
  createBackup,
  restoreBackup,
  compareBackups,
  verifyBackup,
  encryptBackup,
  decryptBackup,
  isEncryptedBackup,
  summarizeBackup,
  sortByDependencies,
} = require("../src/db/backup");

const PASSPHRASE = "uma senha longa o bastante";
const scratchClients = [];

async function emptyDatabase({ migrated = true } = {}) {
  const client = createPgliteClient("memory://");
  scratchClients.push(client);
  if (migrated) await runMigrations(client);
  return client;
}

async function seedSource(client) {
  await client.query(
    `INSERT INTO users (id, nome, email, password_hash, xp, avatar_config, last_reward_at,
       terms_version, terms_accepted_at, created_at)
     VALUES ('u1', 'Ana "Aspas" D''Ávila', 'ana@teste.com', 'salt:hash', 120,
       '{"cor":"#fff","itens":["óculos"]}', '2026-11-01T12:34:56.789123Z', '2026-10-14',
       now(), '2026-10-01T08:00:00Z'),
       ('u2', 'Bruno', 'bruno@teste.com', 'salt:hash2', 0, '{}', NULL, NULL, NULL, now())`,
  );
  await client.query(`INSERT INTO user_badges (user_id, badge_id) VALUES ('u1', 'first-mission')`);
  await client.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ('hash-sessao', 'u1', now() + interval '1 day')`,
  );
  await client.query(
    `INSERT INTO challenge_attempts (id, user_id, challenge_id, challenge_type, category, answer,
       feedback, score, quality_tier, was_ideal, xp_awarded, xp_breakdown, evaluator, evaluation,
       attempt_number, reflection)
     VALUES ('a1', 'u1', 'communication-open-1', 'aberto', 'comunicacao',
       E'Linha 1\\nLinha 2 com emoji 🚀 e barra \\\\', 'Bom.', 87.5, 'boa', false, 48,
       '[{"motivo":"base","xp":40}]', 'ai', '{"modelo":"gpt-4o-mini","notas":[80,95]}', 1,
       'Aprendi algo.'),
       ('a2', 'u1', 'communication-open-1', 'aberto', 'comunicacao', 'Segunda', 'Ótimo.',
       91.25, 'ideal', true, 10, '[]', 'heuristic', NULL, 2, NULL)`,
  );
  await client.query(
    `INSERT INTO coach_summaries (user_id, summary, attempts_count, evaluator)
     VALUES ('u1', '{"texto":"Evoluindo."}', 2, 'heuristic')`,
  );
  for (const cost of [0.000123, 0.5]) {
    await db.recordAiUsage(
      {
        feature: "evaluation",
        model: "gpt-4o-mini",
        ok: true,
        promptTokens: 100,
        completionTokens: 20,
        totalTokens: 120,
        latencyMs: 850,
        costUsd: cost,
      },
      client,
    );
  }
}

let source;
let backup;

test.before(async () => {
  source = await db.initDatabase();
  await seedSource(source);
  backup = await createBackup(source);
});

test.after(async () => {
  await Promise.all(scratchClients.map((client) => client.close()));
  await db.closeClient();
});

test("o backup leva todas as tabelas, as migrações e as sementes de conteúdo", () => {
  assert.equal(backup.formato, "skillupdev-backup");
  assert.ok(backup.migracoes.includes("001_initial.sql"));
  assert.ok(!("schema_migrations" in backup.tabelas));

  const counts = summarizeBackup(backup);
  assert.equal(counts.users, 2);
  assert.equal(counts.challenge_attempts, 2);
  assert.equal(counts.ai_usage, 2);
  assert.ok(counts.challenges >= 30, "sementes de desafios");
  assert.ok(counts.badges >= 12, "sementes de badges");
  assert.deepEqual(backup.tabelas.users.colunas.slice(0, 3), ["id", "nome", "email"]);
});

test("restaurar num banco vazio e ler de novo devolve exatamente o mesmo conteúdo", async () => {
  const target = await emptyDatabase({ migrated: false });
  const report = await restoreBackup(backup, target);

  assert.equal(report.users, 2);
  assert.equal(report.challenge_attempts, 2);

  const again = await createBackup(target, { now: new Date(backup.criadoEm) });
  const comparison = compareBackups(backup, again);
  assert.equal(comparison.ok, true, JSON.stringify(comparison.tabelas.filter((t) => !t.igual)));

  const { rows } = await target.query("SELECT nome, avatar_config FROM users WHERE id = 'u1'");
  assert.equal(rows[0].nome, `Ana "Aspas" D'Ávila`);
  assert.deepEqual(rows[0].avatar_config, { cor: "#fff", itens: ["óculos"] });

  const attempt = await target.query("SELECT answer, score FROM challenge_attempts WHERE id='a1'");
  assert.equal(attempt.rows[0].answer, "Linha 1\nLinha 2 com emoji 🚀 e barra \\");
  assert.equal(attempt.rows[0].score, 87.5);
});

test("depois de restaurar, novos registros de ai_usage continuam a numeração", async () => {
  const target = await emptyDatabase();
  await restoreBackup(backup, target);
  await db.recordAiUsage(
    { feature: "coach", model: "gpt-4o-mini", ok: false, error: "timeout", latencyMs: 20000 },
    target,
  );

  const { rows } = await target.query("SELECT id FROM ai_usage ORDER BY id");
  assert.deepEqual(
    rows.map((row) => Number(row.id)),
    [1, 2, 3],
  );
});

test("a conferência automática aprova o backup íntegro e aponta tabela alterada", async () => {
  const result = await verifyBackup(backup);
  assert.equal(result.ok, true);
  assert.ok(result.tabelas.every((t) => t.igual && t.origem === t.restaurado));

  const tampered = structuredClone(backup);
  tampered.tabelas.users.linhas[0].xp = 999;
  const restored = await emptyDatabase();
  await restoreBackup(tampered, restored);
  const comparison = compareBackups(backup, await createBackup(restored));
  assert.equal(comparison.ok, false);
  assert.deepEqual(
    comparison.tabelas.filter((t) => !t.igual).map((t) => t.tabela),
    ["users"],
  );
});

test("recusa banco com usuários, a menos que a substituição seja confirmada", async () => {
  const target = await emptyDatabase();
  await target.query(
    `INSERT INTO users (id, nome, email, password_hash) VALUES ('x', 'X', 'x@x.com', 'h')`,
  );

  await assert.rejects(restoreBackup(backup, target), /já tem 1 usuário/);

  await restoreBackup(backup, target, { allowNonEmpty: true });
  const { rows } = await target.query("SELECT id FROM users ORDER BY id");
  assert.deepEqual(
    rows.map((row) => row.id),
    ["u1", "u2"],
  );
});

test("falha no meio da gravação não deixa o banco pela metade", async () => {
  const target = await emptyDatabase();
  await target.query(
    `INSERT INTO users (id, nome, email, password_hash) VALUES ('x', 'X', 'x@x.com', 'h')`,
  );
  const broken = structuredClone(backup);
  broken.tabelas.sessions.linhas[0].user_id = "nao-existe";

  await assert.rejects(restoreBackup(broken, target, { allowNonEmpty: true }));
  const { rows } = await target.query("SELECT id FROM users");
  assert.deepEqual(
    rows.map((row) => row.id),
    ["x"],
  );
});

test("recusa backup com migrações diferentes do banco ou desconhecidas do código", async () => {
  const target = await emptyDatabase();

  const older = structuredClone(backup);
  older.migracoes = older.migracoes.slice(0, -1);
  await assert.rejects(restoreBackup(older, target), /migrações diferentes/);

  const newer = structuredClone(backup);
  newer.migracoes.push("999_futuro.sql");
  await assert.rejects(restoreBackup(newer, target), /não conhece \(999_futuro\.sql\)/);

  await assert.rejects(restoreBackup({ formato: "outro" }, target), /não é um backup/);
});

test("backup cifrado: abre com a senha certa e recusa senha errada ou curta", () => {
  const envelope = encryptBackup(backup, PASSPHRASE);

  assert.equal(isEncryptedBackup(envelope), true);
  assert.ok(!JSON.stringify(envelope).includes("ana@teste.com"));
  assert.deepEqual(decryptBackup(envelope, PASSPHRASE), backup);
  assert.throws(() => decryptBackup(envelope, "outra senha qualquer"), /senha errada/);
  assert.throws(() => encryptBackup(backup, "curta"), /12 caracteres/);

  const tampered = { ...envelope, dados: `A${envelope.dados.slice(1)}` };
  assert.throws(() => decryptBackup(tampered, PASSPHRASE), /arquivo alterado/);
});

test("ordem de gravação respeita as chaves estrangeiras", () => {
  const order = sortByDependencies(
    ["sessions", "users", "challenge_versions", "challenges"],
    [
      { child: "sessions", parent: "users" },
      { child: "challenge_versions", parent: "challenges" },
      { child: "challenge_versions", parent: "users" },
    ],
  );
  assert.ok(order.indexOf("users") < order.indexOf("sessions"));
  assert.ok(order.indexOf("challenges") < order.indexOf("challenge_versions"));
  assert.ok(order.indexOf("users") < order.indexOf("challenge_versions"));
});
