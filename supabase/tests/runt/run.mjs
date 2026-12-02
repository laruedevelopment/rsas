// Prueba de la migración 20261202090000_vehiculos_runt.sql contra un PostgreSQL
// desechable (embebido). NO toca ninguna base real. Cómo correrla (en esta carpeta):
//   npm i embedded-postgres pg
//   node run.mjs
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const MIGRACION = path.join(AQUI, '../../migrations/20261202090000_vehiculos_runt.sql');
const DIR = path.join(os.tmpdir(), 'pgtest-runt-' + process.pid);

const server = new EmbeddedPostgres({ databaseDir: DIR, user: 'postgres', password: 'x', port: 45441, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
await server.initialise();
await server.start();
await server.createDatabase('t');
const c = new pg.Client({ host: 'localhost', port: 45441, user: 'postgres', password: 'x', database: 't' });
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
  const como = async (rolBd, texto) => {
    await c.query('begin');
    try {
      await c.query(`set local role ${rolBd}; set local app.rol = 'A'`);
      const r = await c.query(texto);
      await c.query('commit');
      return { filas: r.rows };
    } catch (e) {
      await c.query('rollback');
      return { error: e.message };
    }
  };
  const reservar = (placa, tope) => como('service_role', `select runt_reservar_cupo(1, '${placa}', ${tope}) as id`);
  const a = await reservar('ABC123', 2);
  ok('el servidor aparta cupo', Number(a.filas?.[0].id) > 0, a.error);
  ok('la misma placa en proceso devuelve 0', Number((await reservar('ABC123', 2)).filas[0].id) === 0);
  ok('segunda placa entra', Number((await reservar('XYZ987', 2)).filas[0].id) > 0);
  ok('al llegar al tope devuelve null', (await reservar('KTL356', 2)).filas[0].id === null);
  await como('service_role', `update runt_consultas set estado = 'E' where placa = 'XYZ987'`);
  ok('una consulta fallida libera el cupo', Number((await reservar('KTL356', 2)).filas[0].id) > 0);
  ok('un usuario no puede apartar cupo ni escribir', !!(await como('authenticated', `select runt_reservar_cupo(1, 'AAA111', 99)`)).error
    && !!(await como('authenticated', `insert into vehiculos_runt(placa, encontrado) values ('AAA111', true)`)).error
    && !!(await como('authenticated', `delete from runt_consultas`)).error);
  ok('el servidor guarda la ficha', !(await como('service_role', `insert into vehiculos_runt(placa, encontrado, soat_vence) values ('ABC123', true, '2027-01-01')`)).error);
  ok('el usuario la lee', (await como('authenticated', `select * from vehiculos_runt`)).filas?.length === 1);
  ok('el anónimo no lee', !!(await como('anon', `select * from vehiculos_runt`)).error);

  const gestion = fs.readFileSync(path.join(AQUI, '../../migrations/20261203090000_runt_gestion.sql'), 'utf8');
  await c.query(gestion);
  await c.query(gestion);
  ok('la migración de gestión corre dos veces', true);
  const como2 = async (app, texto) => {
    await c.query('begin');
    try {
      await c.query(`set local role authenticated; set local app.rol = '${app}'`);
      const r = await c.query(texto);
      await c.query('commit');
      return { filas: r.rows, n: r.rowCount };
    } catch (e) {
      await c.query('rollback');
      return { error: e.message };
    }
  };
  const upsert = `insert into runt_gestion(placa, cliente_id, descartado, motivo) values ('ABC123', 5, true, 'VENDIDO')
    on conflict (placa, cliente_id) do update set descartado = excluded.descartado, motivo = excluded.motivo`;
  ok('el administrador descarta (y repite)', !(await como2('A', upsert)).error && !(await como2('A', upsert)).error);
  ok('otro rol no descarta', !!(await como2('D', upsert)).error && (await como2('D', `update runt_gestion set descartado = false`)).n === 0);
  ok('otro rol sí lo lee', (await como2('D', `select * from runt_gestion`)).filas?.length === 1);
  ok('nadie borra desde la aplicación', !!(await como2('A', `delete from runt_gestion`)).error);
  ok('motivo desconocido no entra', !!(await como2('A', `update runt_gestion set motivo = 'X'`)).error);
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
