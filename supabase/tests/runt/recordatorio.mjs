// Prueba de la migración 20261204090000_soat_recordatorio_auto.sql contra un PostgreSQL desechable.
// NO toca ninguna base real. Cómo correrla (en esta carpeta): npm i embedded-postgres pg && node recordatorio.mjs
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const MIGRACION = path.join(AQUI, '../../migrations/20261204090000_soat_recordatorio_auto.sql');
const DIR = path.join(os.tmpdir(), 'pgtest-rec-' + process.pid);

const server = new EmbeddedPostgres({ databaseDir: DIR, user: 'postgres', password: 'x', port: 45443, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
await server.initialise();
await server.start();
await server.createDatabase('t');
const c = new pg.Client({ host: 'localhost', port: 45443, user: 'postgres', password: 'x', database: 't' });
await c.connect();

let pass = 0, fail = 0;
const ok = (nombre, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS', nombre); } else { fail++; console.log('  FAIL', nombre, extra); }
};
const dia = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

try {
  await c.query(`set timezone = 'UTC';
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create table ramos(id bigint generated always as identity primary key, nombre_ramo text, estado_ramo boolean not null default true);
    create table productos(id bigint generated always as identity primary key, nombre_prod text, ramo_id bigint, aseguradora_id bigint, estado_prod boolean not null default true);
    create table polizas(id bigint generated always as identity primary key, nro_poliza text, cliente_id bigint, asesor_id bigint, intermediario_id bigint,
      ramo_id bigint, producto_id bigint, aseg_id bigint, bien_asegurado text, ffin_poliza timestamptz, prima_poliza numeric not null, valor_poliza numeric not null,
      vlrprimapagada_poliza numeric, obs_poliza text, usuario_id bigint, estado_poliza_id text default 'I', eliminada_en timestamptz, fultmod timestamptz default now());
    insert into ramos(nombre_ramo) values ('LIVIANOS'), ('SOAT');
    insert into productos(nombre_prod, ramo_id, aseguradora_id) values ('LIVIANOS', 1, 5), ('REC SOAT', 2, 9);
    insert into polizas(cliente_id, asesor_id, intermediario_id, ramo_id, producto_id, aseg_id, bien_asegurado, ffin_poliza, prima_poliza, valor_poliza)
      values (7, 3, 4, 1, 1, 5, 'ABC123', '${dia(200)}', 1000, 1190);
    grant usage on schema public to anon, authenticated, service_role;`);
  const sql = fs.readFileSync(MIGRACION, 'utf8');
  await c.query(sql);
  await c.query(sql);
  ok('la migración corre dos veces', true);
  const llamar = async (poliza, placa, vence) => (await c.query('select soat_recordatorio_guardar($1, $2, $3, 1) as r', [poliza, placa, vence])).rows[0].r;
  const recordatorios = async () => (await c.query(`select id, cliente_id, asesor_id, intermediario_id, aseg_id, bien_asegurado, ffin_poliza::date::text as vence, prima_poliza from polizas where producto_id = 2 and eliminada_en is null order by id`)).rows;

  const a = await llamar(1, 'abc-123', dia(100));
  let r = await recordatorios();
  ok('crea el recordatorio con los datos de la póliza', a.accion === 'creado' && r.length === 1 && r[0].bien_asegurado === 'ABC123' && Number(r[0].cliente_id) === 7 && Number(r[0].asesor_id) === 3 && Number(r[0].aseg_id) === 9 && r[0].vence === dia(100), JSON.stringify(r));
  ok('repetir no duplica', (await llamar(1, 'ABC123', dia(100))).accion === 'ya_estaba' && (await recordatorios()).length === 1);
  const b = await llamar(1, 'ABC123', dia(465));
  r = await recordatorios();
  ok('al renovarse, actualiza la fecha del mismo', b.accion === 'actualizado' && r.length === 1 && r[0].vence === dia(465), JSON.stringify(b));
  ok('una fecha anterior no devuelve atrás el recordatorio', (await llamar(1, 'ABC123', dia(100))).accion === 'ya_estaba' && (await recordatorios())[0].vence === dia(465));
  await c.query(`update polizas set nro_poliza = '999', prima_poliza = 400000, ffin_poliza = '${dia(20)}' where producto_id = 2`);
  const d = await llamar(1, 'ABC123', dia(385));
  r = await recordatorios();
  ok('un SOAT vendido no se toca: se crea el recordatorio del ciclo siguiente', d.accion === 'creado' && r.length === 2 && r[0].vence === dia(20) && Number(r[0].prima_poliza) === 400000);
  ok('vencido hace mucho no crea nada', (await llamar(1, 'XYZ987', dia(-200))).motivo === 'vencido_hace_mucho');
  ok('sin póliza de origen no crea nada', (await llamar(999, 'XYZ987', dia(30))).motivo === 'sin_poliza');
  await c.query(`update polizas set eliminada_en = now() where producto_id = 2`);
  ok('los eliminados no cuentan', (await llamar(1, 'ABC123', dia(385))).accion === 'creado');
  let negado = false;
  await c.query('begin');
  try { await c.query('set local role authenticated'); await llamar(1, 'ABC123', dia(30)); } catch { negado = true; }
  await c.query('rollback');
  ok('un usuario no puede llamarla directamente', negado);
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
