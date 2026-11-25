// Prueba de la migración 20261126090000_crm_roles_actividades.sql contra un PostgreSQL
// desechable (embebido). NO toca ninguna base real. Cómo correrla (en esta carpeta):
//   npm i embedded-postgres pg
//   node run.mjs
// Debe terminar con "RESULTADO: N bien, 0 mal".
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const MIGRACION = path.join(AQUI, '../../migrations/20261126090000_crm_roles_actividades.sql');
const DIR = path.join(os.tmpdir(), 'pgtest-crm-' + process.pid);

fs.rmSync(DIR, { recursive: true, force: true });
const server = new EmbeddedPostgres({ databaseDir: DIR, user: 'postgres', password: 'x', port: 45437, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'] });
await server.initialise();
await server.start();
await server.createDatabase('t');
const c = new pg.Client({ host: 'localhost', port: 45437, user: 'postgres', password: 'x', database: 't' });
await c.connect();

let pass = 0, fail = 0;
const ok = (nombre, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS', nombre); } else { fail++; console.log('  FAIL', nombre, extra); }
};

try {
  await c.query(`
create role anon nologin; create role authenticated nologin;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create table usuarios(id bigint primary key, apodo_usuario text, rol text, asesor_id bigint, estado_usuario boolean default true);
create table clientes(id bigint primary key, nombre_cliente text, asesor_id bigint);
create table polizas(id bigint primary key, cliente_id bigint references clientes(id));
create function app_usuario_id() returns bigint language sql stable as $$
  select case when (auth.jwt() ->> 'sub') ~ '^[0-9]+$' then (auth.jwt() ->> 'sub')::bigint end $$;
create function app_rol() returns text language sql stable security definer set search_path = public as $$
  select u.rol from usuarios u where u.id = app_usuario_id() and u.estado_usuario $$;
grant usage on schema public, auth to authenticated, anon;
-- 1 admin, 2 digitador, 3 coordinador (asesor 10), 4 asesor (asesor 20, depende de 3), 5 asesor (asesor 30), 6 inactivo
insert into usuarios values (1,'ADMIN','A',null,true), (2,'DIGI','D',null,true), (3,'COORD','D',10,true),
  (4,'ASE1','D',20,true), (5,'ASE2','D',30,true), (6,'FUERA','D',20,false);
insert into clientes values (100,'DE 10',10), (200,'DE 20',20), (300,'DE 30',30), (400,'SIN ASESOR',null);
insert into polizas values (1,200), (2,300);
`);

  const sql = fs.readFileSync(MIGRACION, 'utf8');
  await c.query(sql);
  await c.query(`delete from rol_permisos where rol = 'ASESOR'; insert into rol_permisos values ('ASESOR','clientes.exportar')`);
  await c.query(sql);
  const ajustado = await c.query(`select permiso from rol_permisos where rol = 'ASESOR'`);
  ok('corre dos veces y no pisa permisos ajustados', ajustado.rows.length === 1 && ajustado.rows[0].permiso === 'clientes.exportar');

  const como = async (usuario, texto, valores = []) => {
    await c.query('begin');
    try {
      await c.query('set local role authenticated');
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: String(usuario) })]);
      const r = await c.query(texto, valores);
      await c.query('commit');
      return { filas: r.rows };
    } catch (e) {
      await c.query('rollback');
      return { error: e.message };
    }
  };
  const visibles = async (u) => (await como(u, 'select id from clientes_prueba')).filas?.map((f) => Number(f.id)).join(',');
  await c.query(`create view clientes_prueba as select id from clientes where cliente_visible(id) order by id; grant select on clientes_prueba to authenticated`);

  ok('admin asigna perfiles', !(await como(1, `select crm_asignar_perfil(3,'COORDINADOR')`)).error
    && !(await como(1, `select crm_asignar_perfil(4,'ASESOR',3)`)).error
    && !(await como(1, `select crm_asignar_perfil(5,'ASESOR')`)).error);
  ok('digitador NO asigna perfiles', !!(await como(2, `select crm_asignar_perfil(2,'ADMIN')`)).error);
  ok('no se permite un círculo de jefes', !!(await como(1, `select crm_asignar_perfil(3,'COORDINADOR',4)`)).error);
  ok('nadie escribe las tablas directamente', !!(await como(4, `insert into usuario_perfiles values (4,'ADMIN',null)`)).error
    && !!(await como(4, `insert into rol_permisos values ('ASESOR','clientes.ver_todos')`)).error
    && !!(await como(4, `insert into cliente_actividades(cliente_id,tipo,asunto,estado) values (200,'N','x','H')`)).error);

  ok('admin ve todos', (await visibles(1)) === '100,200,300,400');
  ok('digitador ve todos (como hoy)', (await visibles(2)) === '100,200,300,400');
  ok('coordinador ve los suyos y los de su equipo', (await visibles(3)) === '100,200');
  ok('asesor ve solo los suyos', (await visibles(4)) === '200' && (await visibles(5)) === '300');
  ok('usuario inactivo no ve nada', (await visibles(6)) === '');

  const crear = (u, args) => como(u, `select actividad_crear(${args}) as id`);
  const nota = await crear(4, `200,'N','Pidió cotización de hogar'`);
  ok('asesor registra una nota en su cliente', !nota.error, nota.error);
  ok('no registra en un cliente ajeno', !!(await crear(4, `300,'N','x'`)).error);
  ok('no registra con póliza de otro cliente', !!(await crear(4, `200,'L','x',null,null,null,2`)).error);
  ok('tipo y asunto se validan', !!(await crear(4, `200,'Z','x'`)).error && !!(await crear(4, `200,'N','   '`)).error);
  ok('asesor no asigna a otros', !!(await crear(4, `200,'T','Llamar',null,null,5`)).error);
  const tarea = await crear(3, `200,'T','Enviar cotización',null,current_date,4`);
  ok('coordinador asigna a su equipo', !tarea.error, tarea.error);
  ok('coordinador no asigna fuera del equipo', !!(await crear(3, `200,'T','x',null,null,5`)).error);
  ok('admin asigna a cualquiera activo, no a inactivos', !(await crear(1, `300,'T','x',null,null,5`)).error && !!(await crear(1, `300,'T','x',null,null,6`)).error);

  const estados = (await como(1, `select tipo, estado, asignado_a from cliente_actividades order by id`)).filas;
  ok('nota nace hecha; tarea nace pendiente y asignada', estados[0].estado === 'H' && estados[1].estado === 'P' && Number(estados[1].asignado_a) === 4);
  ok('asesor ve solo actividades de sus clientes', (await como(5, `select count(*)::int n from cliente_actividades`)).filas[0].n === 1);

  const idTarea = tarea.filas?.[0].id;
  ok('otro asesor no puede cerrar la tarea', !!(await como(5, `select actividad_cambiar_estado(${idTarea},'H')`)).error);
  ok('el asignado no la anula (no la creó)', !!(await como(4, `select actividad_cambiar_estado(${idTarea},'X')`)).error);
  ok('el asignado la marca hecha', !(await como(4, `select actividad_cambiar_estado(${idTarea},'H')`)).error);
  ok('una hecha no se vuelve a cerrar', !!(await como(4, `select actividad_cambiar_estado(${idTarea},'H')`)).error);
  ok('admin puede anular una ajena y queda el rastro', !(await como(1, `select actividad_cambiar_estado(${idTarea},'X')`)).error
    && (await como(1, `select estado from cliente_actividades where id = ${idTarea}`)).filas[0].estado === 'X');

  const mios = (await como(4, `select crm_mis_permisos() p`)).filas[0].p;
  ok('mis permisos devuelve el perfil', mios.perfil === 'ASESOR');
  ok('la bitácora solo la ve quien administra roles', (await como(4, `select * from crm_bitacora`)).filas.length === 0
    && (await como(1, `select * from crm_bitacora`)).filas.length === 3);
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
