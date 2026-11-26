// Validação das variáveis de ambiente, feita uma vez na inicialização (server.js).
// Erros impedem o servidor de subir; avisos só aparecem no log.
// Função pura sobre o objeto de ambiente, para ser testável sem mexer em process.env.
const NODE_ENVS = ["development", "production", "test"];
const EMAIL_PROVIDERS = ["resend"];
const LOG_LEVELS = ["debug", "info", "warn", "error", "silent"];

const read = (env, name) => String(env[name] ?? "").trim();

function parseUrl(value, protocols) {
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) ? url : null;
  } catch (_error) {
    return null;
  }
}

function isProductionEnv(env) {
  return read(env, "NODE_ENV") === "production" || Boolean(read(env, "RENDER"));
}

function validateEnv(env = process.env) {
  const errors = [];
  const warnings = [];
  const production = isProductionEnv(env);

  const port = read(env, "PORT");
  if (port && !(Number.isInteger(Number(port)) && Number(port) > 0 && Number(port) <= 65535)) {
    errors.push(`PORT inválida ("${port}"): use um número entre 1 e 65535.`);
  }

  const nodeEnv = read(env, "NODE_ENV");
  if (nodeEnv && !NODE_ENVS.includes(nodeEnv)) {
    errors.push(`NODE_ENV inválido ("${nodeEnv}"): use ${NODE_ENVS.join(", ")}.`);
  }

  // Banco
  const databaseUrl = read(env, "DATABASE_URL");
  if (databaseUrl && !parseUrl(databaseUrl, ["postgres:", "postgresql:"])) {
    errors.push("DATABASE_URL inválida: use uma connection string postgres:// ou postgresql://.");
  }
  if (!databaseUrl && production) {
    errors.push("DATABASE_URL não definida. Em produção o banco precisa ser PostgreSQL.");
  }

  // URLs públicas
  const appBaseUrl = read(env, "APP_BASE_URL");
  const parsedBaseUrl = appBaseUrl ? parseUrl(appBaseUrl, ["http:", "https:"]) : null;
  if (appBaseUrl && !parsedBaseUrl) {
    errors.push("APP_BASE_URL inválida: use uma URL completa, como https://seu-dominio.com.");
  }
  if (production) {
    if (!appBaseUrl) {
      errors.push(
        "APP_BASE_URL não definida. Em produção ela é usada nos links enviados por e-mail.",
      );
    } else if (parsedBaseUrl && parsedBaseUrl.protocol !== "https:") {
      errors.push("APP_BASE_URL precisa usar https em produção.");
    }
  } else if (!appBaseUrl) {
    warnings.push("APP_BASE_URL não definido. Links de e-mail apontarão para localhost.");
  }

  const frontendUrl = read(env, "FRONTEND_URL");
  if (frontendUrl && !parseUrl(frontendUrl, ["http:", "https:"])) {
    errors.push("FRONTEND_URL inválida: use uma URL completa, como https://seu-dominio.com.");
  }

  // E-mail (Resend)
  const emailProvider = read(env, "EMAIL_PROVIDER").toLowerCase();
  const resendKey = read(env, "RESEND_API_KEY");
  const emailFrom = read(env, "EMAIL_FROM");
  if (emailProvider && !EMAIL_PROVIDERS.includes(emailProvider)) {
    errors.push(`EMAIL_PROVIDER inválido ("${emailProvider}"): use ${EMAIL_PROVIDERS.join(", ")}.`);
  } else if (emailProvider || resendKey) {
    const missing = [!resendKey && "RESEND_API_KEY", !emailFrom && "EMAIL_FROM"].filter(Boolean);
    if (missing.length > 0) {
      const message = `E-mail configurado pela metade: falta ${missing.join(" e ")}.`;
      (production ? errors : warnings).push(message);
    }
  } else if (production) {
    warnings.push("Envio de e-mail não configurado: a recuperação de senha não enviará links.");
  }

  if (production && read(env, "ALLOW_RESET_PREVIEW") === "true") {
    warnings.push("ALLOW_RESET_PREVIEW=true é ignorado em produção. Remova a variável.");
  }

  const timeZone = read(env, "APP_TIMEZONE");
  if (timeZone) {
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone });
    } catch (_error) {
      errors.push(
        `APP_TIMEZONE inválido ("${timeZone}"): use um fuso IANA, como America/Sao_Paulo.`,
      );
    }
  }

  for (const name of ["STUDY_ENABLED", "ROBOTS_NOINDEX"]) {
    const value = read(env, name);
    if (value && !["true", "false"].includes(value)) {
      errors.push(`${name} inválido ("${value}"): use true ou false.`);
    }
  }

  // IA
  if (!read(env, "OPENAI_API_KEY")) {
    warnings.push("OPENAI_API_KEY não definida. Respostas abertas usarão a avaliação heurística.");
  }

  for (const name of ["OPENAI_PRICE_INPUT", "OPENAI_PRICE_OUTPUT", "AI_MONTHLY_BUDGET_USD"]) {
    const value = read(env, name);
    if (value && !(Number.isFinite(Number(value)) && Number(value) >= 0)) {
      errors.push(`${name} inválido ("${value}"): use um número maior ou igual a zero, como 0.15.`);
    }
  }
  const model = read(env, "OPENAI_MODEL");
  if (model && !model.startsWith("gpt-4o-mini") && !read(env, "OPENAI_PRICE_INPUT")) {
    warnings.push(
      `OPENAI_MODEL=${model} sem OPENAI_PRICE_INPUT/OUTPUT: o custo no painel usa o preço do gpt-4o-mini.`,
    );
  }

  // Logs e alertas
  const logLevel = read(env, "LOG_LEVEL").toLowerCase();
  if (logLevel && !LOG_LEVELS.includes(logLevel)) {
    errors.push(`LOG_LEVEL inválido ("${logLevel}"): use ${LOG_LEVELS.join(", ")}.`);
  }
  const logFormat = read(env, "LOG_FORMAT").toLowerCase();
  if (logFormat && !["json", "pretty"].includes(logFormat)) {
    errors.push(`LOG_FORMAT inválido ("${logFormat}"): use json ou pretty.`);
  }
  const alertWebhook = read(env, "ALERT_WEBHOOK_URL");
  if (alertWebhook && !parseUrl(alertWebhook, ["https:"])) {
    errors.push("ALERT_WEBHOOK_URL inválida: use a URL https do webhook (Discord ou Slack).");
  }
  if (!alertWebhook && production) {
    warnings.push("ALERT_WEBHOOK_URL não definida: erros graves ficarão só no log, sem alerta.");
  }

  // Administrador
  const adminEmail = read(env, "ADMIN_EMAIL");
  if (adminEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
    errors.push(`ADMIN_EMAIL inválido ("${adminEmail}").`);
  }
  const adminPassword = String(env.ADMIN_PASSWORD ?? "");
  if (adminPassword && adminPassword.length < 12) {
    warnings.push("ADMIN_PASSWORD tem menos de 12 caracteres. Use uma senha mais forte.");
  }

  return { errors, warnings };
}

module.exports = {
  isProductionEnv,
  validateEnv,
};
