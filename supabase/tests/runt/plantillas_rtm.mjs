// Prueba de la migración 20261209090000_plantillas_rtm.sql contra un PostgreSQL desechable.
// NO toca ninguna base real. Cómo correrla (en esta carpeta): npm i embedded-postgres pg && node plantillas_rtm.mjs
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const migracion = (n) => fs.readFileSync(path.join(AQUI, '../../migrations', n), 'utf8');
const DIR = path.join(os.tmpdir(), 'pgtest-plantillas-rtm-' + process.pid);

const server = new EmbeddedPostgres({ databaseDir: DIR, user: 'postgres', password: 'x', port: 45447, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
await server.initialise();
await server.start();
await server.createDatabase('t');
const c = new pg.Client({ host: 'localhost', port: 45447, user: 'postgres', password: 'x', database: 't' });
await c.connect();

let pass = 0, fail = 0;
const ok = (nombre, cond) => { if (cond) { pass++; console.log('  PASS', nombre); } else { fail++; console.log('  FAIL', nombre); } };
const falla = (texto) => c.query(texto).then(() => false, () => true);
const insertar = (clave) => `insert into plantillas_mensaje(clave, texto) values ('${clave}', 'Hola')`;

try {
  await c.query(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create function app_rol() returns text language sql stable as $$ select 'A'::text $$;`);
  await c.query(migracion('20261203100000_plantillas_mensaje.sql'));
  await c.query(insertar('soat_vencido'));
  ok('antes no acepta la técnico-mecánica', await falla(insertar('rtm_vencido')));
  const sql = migracion('20261209090000_plantillas_rtm.sql');
  await c.query(sql);
  await c.query(sql);
  ok('la migración corre dos veces', true);
  ok('acepta los dos textos nuevos', !(await falla(insertar('rtm_vencido'))) && !(await falla(insertar('rtm_por_vencer'))));
  ok('sigue rechazando claves inventadas', await falla(insertar('otra')));
  ok('no se pierde lo guardado', (await c.query('select count(*)::int n from plantillas_mensaje')).rows[0].n === 3);
} catch (e) {
  fail++;
  console.log('  FAIL error inesperado:', e.message);
} finally {
  await c.end();
  await server.stop();
  try { fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
console.log(`RESULTADO: ${pass} bien, ${fail} mal`);
process.exit(fail ? 1 : 0);
