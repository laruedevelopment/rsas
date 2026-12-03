// Prueba de 20261205090000_runt_gestion_todos.sql contra un PostgreSQL desechable. NO toca
// ninguna base real. Cómo correrla (en esta carpeta): npm i embedded-postgres pg && node gestion_todos.mjs
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const sql = (f) => fs.readFileSync(path.join(AQUI, '../../migrations', f), 'utf8');
const DIR = path.join(os.tmpdir(), 'pgtest-todos-' + process.pid);

const server = new EmbeddedPostgres({ databaseDir: DIR, user: 'postgres', password: 'x', port: 45444, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
await server.initialise();
await server.start();
await server.createDatabase('t');
const c = new pg.Client({ host: 'localhost', port: 45444, user: 'postgres', password: 'x', database: 't' });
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
  await c.query(sql('20261203090000_runt_gestion.sql'));
  await c.query(sql('20261205090000_runt_gestion_todos.sql'));
  await c.query(sql('20261205090000_runt_gestion_todos.sql'));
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
  // Como lo envía la aplicación (upsert).
  const descartar = (uid, v) => `insert into runt_gestion(placa, cliente_id, descartado, motivo, nota, usuario_id, fecha)
    values ('ABC123', 5, ${v}, 'VENDIDO', null, ${uid}, now())
    on conflict (placa, cliente_id) do update set placa = excluded.placa, cliente_id = excluded.cliente_id, descartado = excluded.descartado, motivo = excluded.motivo, nota = excluded.nota, usuario_id = excluded.usuario_id, fecha = excluded.fecha`;
  const a = await como('authenticated', 'D', 2, descartar(2, true));
  ok('el digitador descarta', !a.error, a.error);
  const b = await como('authenticated', 'S', 3, descartar(3, false));
  ok('otro rol restaura', !b.error, b.error);
  ok('no puede firmar a nombre de otro', !!(await como('authenticated', 'D', 2, descartar(9, true))).error);
  ok('sin rol de la aplicación no puede', !!(await como('authenticated', '', 2, descartar(2, true))).error);
  ok('nadie desde la aplicación escribe el documento del propietario', !!(await como('authenticated', 'A', 1, `update runt_gestion set documento = '123'`)).error);
  ok('el servidor sí', !(await como('service_role', '', 1, `update runt_gestion set tipo_documento = 'CC', documento = '123'`)).error);
  ok('descartar de nuevo conserva ese documento', !(await como('authenticated', 'D', 2, descartar(2, true))).error
    && (await c.query('select documento from runt_gestion')).rows[0].documento === '123');
  ok('nadie borra', !!(await como('authenticated', 'A', 1, `delete from runt_gestion`)).error);
  ok('el anónimo no lee', !!(await como('anon', '', 1, `select * from runt_gestion`)).error);
} catch (e) {
  fail++;
  console.log('  FAIL error inesperado:', e.message);
} finally {
  await c.end();
  await server.stop();
  // En Windows el servidor puede soltar la carpeta un instante después.
  try { fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* queda en temporales */ }
}
console.log(`RESULTADO: ${pass} bien, ${fail} mal`);
process.exit(fail ? 1 : 0);
