const path = require("path");

require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const { isProductionEnv } = require("./env");

// Produção: NODE_ENV=production ou hospedagem no Render (que sempre define RENDER).
const IS_PRODUCTION = isProductionEnv(process.env);

const PORT = Number(process.env.PORT) || 3000;
const FRONTEND_DIR = path.join(__dirname, "..", "..", "frontend");
// PostgreSQL (Neon em produção). Sem DATABASE_URL, o desenvolvimento local usa o PGlite,
// gravando em PGLITE_DATA_DIR ("memory://" mantém tudo só em memória, como nos testes).
const DATABASE_URL = String(process.env.DATABASE_URL || "").trim();
const PGLITE_DATA_DIR = process.env.PGLITE_DATA_DIR || path.join(__dirname, "..", "data", "pglite");

// Fuso que define a virada do dia para o bônus de acesso diário (padrão: horário de Brasília).
const APP_TIMEZONE = String(process.env.APP_TIMEZONE || "").trim() || "America/Sao_Paulo";

const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
// Preço da OpenAI em dólares por milhão de tokens, para estimar o custo no painel. O padrão é o
// do gpt-4o-mini; com outro modelo, defina OPENAI_PRICE_INPUT e OPENAI_PRICE_OUTPUT.
const numberOr = (value, fallback) => {
  const text = String(value ?? "").trim();
  return text && Number.isFinite(Number(text)) ? Number(text) : fallback;
};
const OPENAI_PRICE_INPUT = numberOr(process.env.OPENAI_PRICE_INPUT, 0.15);
const OPENAI_PRICE_OUTPUT = numberOr(process.env.OPENAI_PRICE_OUTPUT, 0.6);
// Orçamento mensal da IA em dólares (opcional): o painel mostra quanto já foi usado.
const AI_MONTHLY_BUDGET_USD = numberOr(process.env.AI_MONTHLY_BUDGET_USD, null);

const PASSWORD_RESET_TTL_MINUTES = 30;
const PASSWORD_RESET_TTL_MS = PASSWORD_RESET_TTL_MINUTES * 60 * 1000;
const SESSION_TTL_DAYS = 30;
const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
const RESEND_API_URL = process.env.RESEND_API_URL || "https://api.resend.com/emails";
const OPENAI_TIMEOUT_MS = 20 * 1000;
const EMAIL_TIMEOUT_MS = 10 * 1000;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@skillupdev.com";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const FRONTEND_URL = process.env.FRONTEND_URL;
// Estudo piloto do TCC (questionários pré e pós). Desligado por padrão desde o fim do estudo;
// com STUDY_ENABLED=true os convites e questionários voltam para a jornada.
const STUDY_ENABLED = String(process.env.STUDY_ENABLED || "").trim() === "true";
// Staging: pede aos buscadores que não indexem nem sigam o site (cabeçalho X-Robots-Tag).
const ROBOTS_NOINDEX = String(process.env.ROBOTS_NOINDEX || "").trim() === "true";
const STUDY_MIN_CHALLENGES = 10;
const STUDY_VERSION = 2;
// Versão vigente dos Termos de uso e da Política de privacidade (data da publicação).
// Ao mudar os textos de forma relevante, atualize aqui e nas páginas terms.html e privacy.html.
const TERMS_VERSION = "2026-10-14";
const MAX_NAME_LENGTH = 200;
const MIN_PASSWORD_LENGTH = 6;
const MIN_OPEN_ANSWER_LENGTH = 30;
const MAX_OPEN_ANSWER_LENGTH = 3000;
const MAX_REFLECTION_LENGTH = 1000;

module.exports = {
  IS_PRODUCTION,
  PORT,
  FRONTEND_DIR,
  DATABASE_URL,
  PGLITE_DATA_DIR,
  APP_TIMEZONE,
  OPENAI_MODEL,
  OPENAI_PRICE_INPUT,
  OPENAI_PRICE_OUTPUT,
  AI_MONTHLY_BUDGET_USD,
  PASSWORD_RESET_TTL_MINUTES,
  PASSWORD_RESET_TTL_MS,
  SESSION_TTL_DAYS,
  SESSION_TTL_MS,
  RESEND_API_URL,
  OPENAI_TIMEOUT_MS,
  EMAIL_TIMEOUT_MS,
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  FRONTEND_URL,
  STUDY_ENABLED,
  ROBOTS_NOINDEX,
  STUDY_MIN_CHALLENGES,
  STUDY_VERSION,
  TERMS_VERSION,
  MAX_NAME_LENGTH,
  MIN_PASSWORD_LENGTH,
  MIN_OPEN_ANSWER_LENGTH,
  MAX_OPEN_ANSWER_LENGTH,
  MAX_REFLECTION_LENGTH,
};
