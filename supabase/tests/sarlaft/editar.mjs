// Prueba de 20261217090000_sarlaft_editar.sql contra un PostgreSQL desechable (con las dos migraciones
// anteriores de SARLAFT). NO toca ninguna base real. Cómo correrla (en esta carpeta, con node_modules de
// run.mjs): node editar.mjs
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const leer = (n) => fs.readFileSync(path.join(AQUI, '../../migrations', n), 'utf8');
const DIR = path.join(os.tmpdir(), 'pgtest-sarlaft-ed-' + process.pid);

const server = new EmbeddedPostgres({ databaseDir: DIR, user: 'postgres', password: 'x', port: 45449, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
await server.initialise();
await server.start();
await server.createDatabase('t');
const c = new pg.Client({ host: 'localhost', port: 45449, user: 'postgres', password: 'x', database: 't' });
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
  await c.query(leer('20261210090000_permisos_sarlaft.sql'));
  await c.query(leer('20261214090000_sarlaft_endurecer.sql'));
  const SQL = leer('20261217090000_sarlaft_editar.sql');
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
  const permiso = (rol, n) => `insert into permisos_modulo(modulo, rol, nivel) values ('sarlaft', '${rol}', '${n}')
    on conflict (modulo, rol) do update set nivel = excluded.nivel`;
  const editar = (id, nombre = 'PERSONA CORREGIDA', fecha = '2026-04-21', datos = `{"numero_documento":"123.456","direccion":"Carrera 18 # 158-72"}`) =>
    `select sarlaft_editar(${id}, '${nombre}', 'CC', '${fecha}', null, '${datos}'::jsonb)`;

  await como('authenticated', 'A', 1, `insert into sarlaft(doc_norm, nombre, fecha_diligenciamiento, datos, usuario_id)
    values ('123456', 'PERSONA DE PRUEBA', '2026-04-20', '{"direccion": "Carrera 18 5872"}', 1)`);

  ok('el administrador corrige la dirección', !(await como('authenticated', 'A', 1, editar(1))).error);
  const f = (await como('authenticated', 'A', 1, `select nombre, fecha_diligenciamiento::text f, datos->>'direccion' d, editado_por, editado_en is not null e from sarlaft where id = 1`)).filas?.[0];
  ok('quedó el dato nuevo y quién lo editó', f?.d === 'Carrera 18 # 158-72' && f?.nombre === 'PERSONA CORREGIDA' && f?.f === '2026-04-21' && String(f?.editado_por) === '1' && f?.e === true, JSON.stringify(f));
  const antes = (await como('authenticated', 'A', 1, `select antes->'datos'->>'direccion' d, antes->>'nombre' n from sarlaft_ediciones`)).filas;
  ok('se guardó una copia de lo anterior', antes?.length === 1 && antes[0].d === 'Carrera 18 5872' && antes[0].n === 'PERSONA DE PRUEBA', JSON.stringify(antes));
  ok('el documento se recalcula (123.456 → 123456)', (await como('authenticated', 'A', 1, `select doc_norm from sarlaft where id = 1`)).filas?.[0]?.doc_norm === '123456');
  ok('cambiar el número lo pasa a otra persona', !(await como('authenticated', 'A', 1, editar(1, 'OTRA', '2026-04-21', `{"numero_documento":"CC 999-88"}`))).error
    && (await como('authenticated', 'A', 1, `select doc_norm from sarlaft where id = 1`)).filas?.[0]?.doc_norm === 'CC99988');
  ok('cada edición suma una copia', (await como('authenticated', 'A', 1, `select count(*)::int n from sarlaft_ediciones`)).filas?.[0]?.n === 2);

  ok('sin número de documento no deja', !!(await como('authenticated', 'A', 1, editar(1, 'X Y', '2026-04-21', `{"direccion":"a"}`))).error);
  ok('no deja una fecha futura', !!(await como('authenticated', 'A', 1, editar(1, 'X Y', '2999-01-01'))).error);
  ok('no deja un nombre vacío', !!(await como('authenticated', 'A', 1, editar(1, ' '))).error);
  ok('no deja datos que no sean un objeto', !!(await como('authenticated', 'A', 1, `select sarlaft_editar(1, 'X Y', 'CC', '2026-04-21', null, '[1]'::jsonb)`)).error);
  ok('un formulario que no existe falla', !!(await como('authenticated', 'A', 1, editar(99))).error);

  ok('el digitador sin permiso no edita', !!(await como('authenticated', 'D', 2, editar(1))).error);
  ok('con solo "ver" tampoco', !(await como('authenticated', 'A', 1, permiso('D', 'V'))).error && !!(await como('authenticated', 'D', 2, editar(1))).error);
  ok('con "registrar" sí edita', !(await como('authenticated', 'A', 1, permiso('D', 'E'))).error && !(await como('authenticated', 'D', 2, editar(1))).error);
  ok('el anónimo no puede llamar la función', !!(await como('anon', '', 1, editar(1))).error);

  ok('la copia solo la lee el administrador', (await como('authenticated', 'D', 2, `select * from sarlaft_ediciones`)).filas?.length === 0
    && (await como('authenticated', 'A', 1, `select * from sarlaft_ediciones`)).filas?.length >= 3);
  ok('nadie escribe ni borra la copia a mano', !!(await como('authenticated', 'A', 1, `delete from sarlaft_ediciones`)).error
    && !!(await como('authenticated', 'A', 1, `insert into sarlaft_ediciones(sarlaft_id, antes) values (1, '{}')`)).error);
  ok('editar directo en la tabla sigue cerrado', !!(await como('authenticated', 'A', 1, `update sarlaft set nombre = 'X Y' where id = 1`)).error);

  await como('authenticated', 'A', 1, `select sarlaft_anular(1)`);
  ok('un formulario anulado no se edita', !!(await como('authenticated', 'A', 1, editar(1))).error);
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
