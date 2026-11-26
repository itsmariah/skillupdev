// Staging (ROBOTS_NOINDEX=true): páginas e API pedem aos buscadores que não indexem o site.
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: "",
  PGLITE_DATA_DIR: "memory://",
  OPENAI_API_KEY: "",
  ROBOTS_NOINDEX: "true",
});

const test = require("node:test");
const assert = require("node:assert/strict");

const app = require("../src/app");
const db = require("../src/db");

let server;
let baseUrl;

test.before(async () => {
  await db.initDatabase();
  server = app.listen(0);
  baseUrl = `http://localhost:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await db.closeClient();
});

test("staging responde com X-Robots-Tag noindex nas páginas e na API", async () => {
  for (const path of ["/", "/pages/login.html", "/api/health"]) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow", path);
  }
});
