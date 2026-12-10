// Prueba de 20261210090000_permisos_sarlaft.sql contra un PostgreSQL desechable. NO toca ninguna
// base real. Cómo correrla (en esta carpeta): npm i embedded-postgres pg && node run.mjs
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const SQL = fs.readFileSync(path.join(AQUI, '../../migrations/20261210090000_permisos_sarlaft.sql'), 'utf8');
const DIR = path.join(os.tmpdir(), 'pgtest-sarlaft-' + process.pid);

const server = new EmbeddedPostgres({ databaseDir: DIR, user: 'postgres', password: 'x', port: 45448, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
await server.initialise();
await server.start();
await server.createDatabase('t');
const c = new pg.Client({ host: 'localhost', port: 45448, user: 'postgres', password: 'x', database: 't' });
await c.connect();

let pass = 0, fail = 0;
const ok = (nombre, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS', nombre); } else { fail++; console.log('  FAIL', nombre, extra); }
};

try {
  await c.query(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create function app_rol() returns text language sql stable as $$ select nullif(current_setting('app.rol', true), '') $$;
    create function app_usuario_id() returns bigint language sql stable as $$ select nullif(current_setting('app.uid', true), '')::bigint $$;
    grant usage on schema public to anon, authenticated, service_role;`);
  await c.query(SQL);
  await c.query(SQL);
  ok('la migración corre dos veces', true);

  const como = async (rolBd, app, uid, texto) => {
    await c.query('begin');
    try {
      await c.query(`set local role ${rolBd}; set local app.rol = '${app}'; set local app.uid = '${uid}'`);
      const r = await c.query(texto);
      await c.query('commit');
      return { filas: r.rows, n: r.rowCount };
    } catch (e) {
      await c.query('rollback');
      return { error: e.message };
    }
  };
  const nuevo = (uid, extra = '') => `insert into sarlaft(doc_norm, nombre, fecha_diligenciamiento, datos, usuario_id${extra ? ', enlace' : ''})
    values ('123456', 'PERSONA DE PRUEBA', '2026-04-20', '{"ingresos_mensuales": 1}', ${uid}${extra ? `, '${extra}'` : ''})`;
  const nivel = async (app) => (await como('authenticated', app, 2, `select nivel_modulo('sarlaft') n`)).filas?.[0]?.n;
  const permiso = (rol, n) => `insert into permisos_modulo(modulo, rol, nivel) values ('sarlaft', '${rol}', '${n}')
    on conflict (modulo, rol) do update set nivel = excluded.nivel`;
  const veo = async (app) => (await como('authenticated', app, 2, `select * from sarlaft`)).filas?.length;

  ok('de entrada solo el administrador', await nivel('A') === 'E' && await nivel('D') === 'N' && await nivel('S') === 'N' && await nivel('') === 'N');
  ok('el administrador registra', !(await como('authenticated', 'A', 1, nuevo(1))).error);
  ok('no firma a nombre de otro', !!(await como('authenticated', 'A', 1, nuevo(9))).error);
  ok('sin permiso el digitador no ve ni registra', await veo('D') === 0 && !!(await como('authenticated', 'D', 2, nuevo(2))).error);
  ok('el digitador no se da permisos', !!(await como('authenticated', 'D', 2, permiso('D', 'E'))).error);
  ok('el administrador da "ver" al digitador', !(await como('authenticated', 'A', 1, permiso('D', 'V'))).error && await veo('D') === 1);
  ok('con "ver" no registra ni anula', !!(await como('authenticated', 'D', 2, nuevo(2))).error
    && (await como('authenticated', 'D', 2, `update sarlaft set anulado = true`)).n === 0);
  ok('con "ver" el otro rol sigue sin ver', await veo('S') === 0);
  ok('con "registrar" sí puede', !(await como('authenticated', 'A', 1, permiso('D', 'E'))).error && !(await como('authenticated', 'D', 2, nuevo(2))).error);
  ok('quitar el permiso vuelve a cerrar', !(await como('authenticated', 'A', 1, permiso('D', 'N'))).error && await veo('D') === 0);
  ok('nadie cambia los datos ni borra', !!(await como('authenticated', 'A', 1, `update sarlaft set datos = '{}'`)).error
    && !!(await como('authenticated', 'A', 1, `delete from sarlaft`)).error);
  ok('sí se anula y se corrige el enlace', !(await como('authenticated', 'A', 1, `update sarlaft set anulado = true, enlace = 'https://drive.google.com/x'`)).error);
  ok('el enlace solo https', !!(await como('authenticated', 'A', 1, nuevo(1, 'javascript:alert(1)'))).error);
  ok('el anónimo no lee', !!(await como('anon', '', 1, `select * from sarlaft`)).error);
} catch (e) {
  fail++;
  console.log('  FAIL error inesperado:', e.message);
} finally {
  await c.end();
  await server.stop();
  try { fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* queda en temporales */ }
}
console.log(`RESULTADO: ${pass} bien, ${fail} mal`);
process.exit(fail ? 1 : 0);
