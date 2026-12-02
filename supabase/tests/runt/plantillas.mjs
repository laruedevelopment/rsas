// Prueba de la migración 20261203100000_plantillas_mensaje.sql contra un PostgreSQL desechable.
// NO toca ninguna base real. Cómo correrla (en esta carpeta): npm i embedded-postgres pg && node plantillas.mjs
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const MIGRACION = path.join(AQUI, '../../migrations/20261203100000_plantillas_mensaje.sql');
const DIR = path.join(os.tmpdir(), 'pgtest-plantillas-' + process.pid);

const server = new EmbeddedPostgres({ databaseDir: DIR, user: 'postgres', password: 'x', port: 45442, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
await server.initialise();
await server.start();
await server.createDatabase('t');
const c = new pg.Client({ host: 'localhost', port: 45442, user: 'postgres', password: 'x', database: 't' });
await c.connect();

let pass = 0, fail = 0;
const ok = (nombre, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS', nombre); } else { fail++; console.log('  FAIL', nombre, extra); }
};

try {
  await c.query(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create function app_rol() returns text language sql stable as $$ select nullif(current_setting('app.rol', true), '') $$;
    grant usage on schema public to anon, authenticated, service_role;`);
  const sql = fs.readFileSync(MIGRACION, 'utf8');
  await c.query(sql);
  await c.query(sql);
  ok('la migración corre dos veces', true);
  const como = async (rolBd, app, texto) => {
    await c.query('begin');
    try {
      await c.query(`set local role ${rolBd}; set local app.rol = '${app}'`);
      const r = await c.query(texto);
      await c.query('commit');
      return { filas: r.rows, n: r.rowCount };
    } catch (e) {
      await c.query('rollback');
      return { error: e.message };
    }
  };
  const guardar = `insert into plantillas_mensaje(clave, texto) values ('soat_vencido', 'Hola {nombre}')
    on conflict (clave) do update set texto = excluded.texto`;
  ok('el administrador guarda (y repite)', !(await como('authenticated', 'A', guardar)).error && !(await como('authenticated', 'A', guardar)).error);
  ok('otro rol no cambia ni borra', !!(await como('authenticated', 'D', guardar)).error
    && (await como('authenticated', 'D', `update plantillas_mensaje set texto = 'x'`)).n === 0
    && (await como('authenticated', 'D', `delete from plantillas_mensaje`)).n === 0);
  ok('todos los usuarios la leen', (await como('authenticated', 'D', `select * from plantillas_mensaje`)).filas?.[0]?.texto === 'Hola {nombre}');
  ok('el anónimo no lee', !!(await como('anon', '', `select * from plantillas_mensaje`)).error);
  ok('ni texto vacío ni clave inventada', !!(await como('authenticated', 'A', `update plantillas_mensaje set texto = '   '`)).error
    && !!(await como('authenticated', 'A', `insert into plantillas_mensaje(clave, texto) values ('otra', 'x')`)).error);
  ok('el administrador restaura', (await como('authenticated', 'A', `delete from plantillas_mensaje where clave = 'soat_vencido'`)).n === 1);
} catch (e) {
  fail++;
  console.log('  FAIL error inesperado:', e.message);
} finally {
  await c.end();
  await server.stop();
  fs.rmSync(DIR, { recursive: true, force: true });
}
console.log(`RESULTADO: ${pass} bien, ${fail} mal`);
process.exit(fail ? 1 : 0);
