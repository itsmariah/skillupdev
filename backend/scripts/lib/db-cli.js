// Utilidades dos scripts de banco (backup e restauração).

// Lê "--nome valor", "--nome=valor" e flags "--nome". O que não é opção vai para _.
function parseArgs(argv, { flags = [], values = [] } = {}) {
  const result = { _: [] };
  for (const flag of flags) result[flag] = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      result._.push(arg);
      continue;
    }

    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (flags.includes(name)) {
      result[name] = true;
    } else if (values.includes(name)) {
      const value = inline ?? argv[(index += 1)];
      if (value === undefined) throw new Error(`Falta o valor de --${name}.`);
      result[name] = value;
    } else {
      throw new Error(`Opção desconhecida: --${name}.`);
    }
  }

  return result;
}

// Descrição do banco para o log, sem usuário nem senha.
function describeTarget(databaseUrl) {
  if (!databaseUrl) return `PGlite local (${require("../../src/config").PGLITE_DATA_DIR})`;
  try {
    const url = new URL(databaseUrl);
    return `PostgreSQL ${url.hostname}${url.pathname}`;
  } catch (_error) {
    return "PostgreSQL (URL inválida)";
  }
}

function targetHost(databaseUrl) {
  try {
    return new URL(databaseUrl).hostname;
  } catch (_error) {
    return "";
  }
}

module.exports = {
  parseArgs,
  targetHost,
  describeTarget,
};
