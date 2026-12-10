// Testes: acesso administrativo fechado por padrão (sem PIN no cliente).
// Executar: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, copyFileSync, writeFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---- carrega data.js em ESM isolado, com localStorage falso ----
const mem = new Map();
globalThis.localStorage = {
  getItem: k => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: k => mem.delete(k),
};
globalThis.addEventListener = () => {};
const tmp = mkdtempSync(join(tmpdir(), "loja-test-"));
writeFileSync(join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["data.js", "seed.js"]) copyFileSync(join(raiz, "js", f), join(tmp, f));
const { createStore } = await import(pathToFileURL(join(tmp, "data.js")).href);

const usuarioAtual = store => new Promise(res => { const off = store.onAuth(u => { off(); res(u); }); });

// PIN antigo lido do histórico do Git, só em memória (nunca impresso).
function pinAntigo() {
  try {
    const revs = execFileSync("git", ["-C", raiz, "log", "--all", "-G", "adminMasterPin", "--format=%H", "--", "js/config.js"], { encoding: "utf8" }).split("\n").filter(Boolean);
    for (const rev of revs) {
      const txt = execFileSync("git", ["-C", raiz, "show", `${rev}:js/config.js`], { encoding: "utf8" });
      const m = txt.match(/adminMasterPin:\s*"([^"]+)"/);
      if (m) return m[1];
    }
  } catch { /* sem histórico */ }
  return null;
}
const PIN = pinAntigo();

test("sem sessão salva, ninguém começa como administrador", async () => {
  mem.clear();
  const u = await usuarioAtual(await createStore({ firebase: null }));
  assert.equal(u, null);
});

test("sessão salva adulterada com isAdmin=true não vira administrador", async () => {
  mem.clear();
  mem.set("stk-demo-auth_user", JSON.stringify({ uid: "admin-x", name: "x", email: "a@b.c", isAdmin: true, authType: "admin_pin" }));
  assert.equal(await usuarioAtual(await createStore({ firebase: null })), null);
  mem.set("stk-demo-auth_user", JSON.stringify({ uid: "guest-1", name: "Ana", isAdmin: true }));
  const u = await usuarioAtual(await createStore({ firebase: null }));
  assert.equal(u.isAdmin, false);
});

test("PIN antigo (do histórico do Git) não abre a gestão", { skip: PIN ? false : "histórico do Git indisponível" }, async () => {
  mem.clear();
  const store = await createStore({ firebase: null, adminEmails: ["admin@systekna.com.br"] });
  await assert.rejects(store.signInWithCredentials("admin@systekna.com.br", PIN), { code: "permission" });
  await assert.rejects(store.signInWithCredentials("", PIN), { code: "permission" });
  assert.equal(await usuarioAtual(store), null);
});

test("e-mail de administrador sozinho não concede acesso; Google no demo é recusado", async () => {
  mem.clear();
  const store = await createStore({ firebase: null, adminEmails: ["admin@systekna.com.br"] });
  await assert.rejects(store.signInWithCredentials("admin@systekna.com.br", ""), { code: "permission" });
  await assert.rejects(store.signIn(), { code: "permission" });
  assert.equal(await usuarioAtual(store), null);
});

test("visitante continua funcionando e sem privilégio", async () => {
  mem.clear();
  const store = await createStore({ firebase: null });
  const g = await store.signInAsGuest("Ana");
  assert.equal(g.isAdmin, false);
  assert.equal((await usuarioAtual(await createStore({ firebase: null }))).isAdmin, false);
});

test("catálogo público segue legível sem login", async () => {
  mem.clear();
  const store = await createStore({ firebase: null });
  const apps = await new Promise(res => { const off = store.onApps(l => { off(); res(l); }); });
  assert.ok(apps.length > 0);
});

test("árvore de trabalho não contém PIN antigo, fallback 123456 nem adminMasterPin", () => {
  const achados = [];
  const andar = d => {
    for (const n of readdirSync(d)) {
      if (n === ".git" || n === "test" || n === "node_modules") continue;
      const p = join(d, n);
      const st = statSync(p);
      if (st.isDirectory()) { andar(p); continue; }
      if (!/\.(js|html|md|json|rules|webmanifest|css)$/.test(n)) continue;
      const t = readFileSync(p, "utf8");
      if (/adminMasterPin|masterPin/.test(t)) achados.push(`${p}: adminMasterPin`);
      if (/(^|[^0-9])123456([^0-9]|$)/.test(t)) achados.push(`${p}: 123456`);
      if (PIN && new RegExp(`(?<![0-9])${PIN}(?![0-9])`).test(t)) achados.push(`${p}: PIN antigo`);
    }
  };
  andar(raiz);
  assert.deepEqual(achados, []);
});

test("regras do Firestore sem e-mail de exemplo na lista de administradores", () => {
  assert.doesNotMatch(readFileSync(join(raiz, "firestore.rules"), "utf8"), /seu-email@/);
});
