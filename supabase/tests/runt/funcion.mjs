// Prueba de la lógica y de la Edge Function "consultar-runt" con Croma y la base SIMULADOS:
// no gasta cupo ni toca ninguna base. Cómo correrla (en esta carpeta):
//   node --experimental-strip-types funcion.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const FUNC = path.join(AQUI, '../../functions');
const runt = await import(pathToFileURL(path.join(FUNC, '_shared/runt.ts')));

let pass = 0, fail = 0;
const ok = (nombre, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS', nombre); } else { fail++; console.log('  FAIL', nombre, extra); }
};

ok('placa normalizada', runt.normalizarPlaca(' abc-123 ') === 'ABC123' && runt.normalizarPlaca('XYZ12D') === 'XYZ12D' && runt.normalizarPlaca('HOLA') === null);
ok('cédula sin puntos ni ceros', runt.documentoParaRunt('CC', '0.063.456.789').numero === '63456789');
ok('NIT sin dígito de verificación', runt.documentoParaRunt('NIT', '900456789-1').numero === '900456789' && runt.documentoParaRunt('NIT', '900.456.789 1').numero === '900456789' && runt.documentoParaRunt('NIT', '900456789').numero === '900456789');
ok('documento vacío', runt.documentoParaRunt('CC', '') === null);

const data = {
  found: true,
  vehicle: { brand: 'MAZDA', line: 'CX50', model_year: '2023', vin: 'V1', restamped_vin: 'NO-GUARDAR', color: 'ROJO' },
  soat_policies: [{ policy_number: '1', insurer: 'A', expiry_date: '2025-01-01' }, { policy_number: '2', insurer: 'B', expiry_date: '2027-03-04', status: 'EMITIDA' }],
  inspections: [{ expiry_date: '2027-05-05', center_name: 'CDA' }],
  pledges: [{ creditor: 'BANCO', creditor_document_number: 'NO-GUARDAR' }],
  procedures: [{ procedure: 'NO-GUARDAR' }],
};
const f = runt.extraerFicha(data);
ok('toma el SOAT que vence más tarde', f.soat_vence === '2027-03-04' && f.soat_aseguradora === 'B' && f.soat_numero === '2');
ok('técnico-mecánica y prenda', f.rtm_vence === '2027-05-05' && f.datos.prendas[0].acreedor === 'BANCO');
ok('no guarda lo que no sirve', !JSON.stringify(f).includes('NO-GUARDAR'));
ok('no encontrado no guarda ficha', runt.extraerFicha({ found: false }).encontrado === false && Object.keys(runt.extraerFicha({ found: false }).datos).length === 0);
const hoy = new Date('2026-12-02T12:00:00');
ok('SOAT con tiempo no se vuelve a consultar', runt.sirveGuardado({ encontrado: true, soat_vence: '2027-08-01', consultado_en: '2026-06-01' }, hoy));
ok('SOAT por vencer se puede reconsultar a la semana', !runt.sirveGuardado({ encontrado: true, soat_vence: '2026-12-10', consultado_en: '2026-11-01' }, hoy) && runt.sirveGuardado({ encontrado: true, soat_vence: '2026-12-10', consultado_en: '2026-12-01' }, hoy));

// ── La función completa ─────────────────────────────────────────────────────
const env = { SUPABASE_URL: 'http://base', SUPABASE_SERVICE_ROLE_KEY: 's', CROMA_API_KEY: 'k', RUNT_TOPE_MENSUAL: '2' };
let atender, rol = 'A';
globalThis.Deno = { env: { get: (k) => env[k] }, serve: (h) => { atender = h; } };
globalThis.__sesion = () => ({ id: '1', rol });
const fuente = fs.readFileSync(path.join(FUNC, 'consultar-runt/index.ts'), 'utf8').replace(
  'import { CORS_HEADERS, jsonError, jsonOk, sesionDeLaPeticion } from "../_shared/comun.ts";',
  `const CORS_HEADERS = {};
const jsonError = (m: string, s: number) => new Response(JSON.stringify({ error: m }), { status: s });
const jsonOk = (d: unknown) => new Response(JSON.stringify(d));
const sesionDeLaPeticion = async (_r: Request) => (globalThis as any).__sesion();`,
).replace('"../_shared/runt.ts"', JSON.stringify(pathToFileURL(path.join(FUNC, '_shared/runt.ts')).href));
const tmp = path.join(AQUI, '_tmp_funcion.ts');
fs.writeFileSync(tmp, fuente);

let guardado = null, usadas = 0, cromaModo = 'ok', gestion = [], sinTablaGestion = false;
const cierres = [], llamadas = [];
const json = (d, status = 200) => new Response(JSON.stringify(d), { status });
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('http://base')) {
    if (u.includes('vw_polizas_busqueda')) return json([{ bien_asegurado: 'abc 123', obs_poliza: null, tipodoc_cliente: 'CC', doc_cliente: '63.456.789', cliente_id: 5 }]);
    if (u.includes('runt_gestion?placa')) return sinTablaGestion ? json({ message: 'no existe' }, 404) : json(gestion);
    if (u.includes('runt_gestion?on_conflict')) { gestion = [JSON.parse(init.body)]; return json([]); }
    if (u.includes('rpc/runt_reservar_cupo')) { if (usadas >= 2) return json(null); usadas++; return json(usadas); }
    if (u.includes('runt_consultas')) { cierres.push(JSON.parse(init.body).estado); if (cierres.at(-1) === 'E') usadas--; return json([]); }
    if (u.includes('vehiculos_runt?placa')) return json(guardado ? [guardado] : []);
    if (u.includes('vehiculos_runt?on_conflict')) { guardado = JSON.parse(init.body); return json([]); }
  }
  llamadas.push({ u, body: init.body, headers: init.headers });
  if (cromaModo === 'sin-cupo') return json({ error: { code: 'plan_limit_reached' } }, 402);
  if (cromaModo === 'lenta') {
    if (u.endsWith('/jobs/j1')) return json({ job: { status: 'completed' }, data });
    return json({ job: { status: 'running', status_url: 'https://api.croma.run/jobs/j1' }, data: null }, 202);
  }
  if (cromaModo === 'falla') return json({ job: { status: 'failed' }, error: { code: 'runt_upstream' } }, 202);
  if (cromaModo === 'no-esta') return json({ data: { found: false } });
  return json({ data });
};
await import(pathToFileURL(tmp));
const pedir = async (body) => { const r = await atender(new Request('http://f', { method: 'POST', body: JSON.stringify(body) })); return { s: r.status, ...(await r.json()) }; };

try {
  rol = 'D';
  ok('solo el administrador', (await pedir({ placa: 'ABC123', polizaId: 1 })).s === 403);
  rol = 'A';
  ok('la placa debe ser de la póliza', (await pedir({ placa: 'ZZZ999', polizaId: 1 })).s === 400 && llamadas.length === 0);
  const r1 = await pedir({ placa: 'ABC123', polizaId: 1 });
  const enviado = JSON.parse(llamadas[0].body);
  ok('consulta con el documento de la base y guarda', r1.s === 200 && r1.registro.soat_vence === '2027-03-04' && enviado.document_number === '63456789' && enviado.plate === 'ABC123' && cierres.at(-1) === 'O');
  const r2 = await pedir({ placa: 'ABC123', polizaId: 1 });
  ok('lo ya consultado no gasta de nuevo', r2.guardado === true && llamadas.length === 1);
  guardado = null; cromaModo = 'falla';
  const r3 = await pedir({ placa: 'ABC123', polizaId: 1 });
  ok('si el RUNT falla no cuenta', r3.s === 502 && cierres.at(-1) === 'E' && usadas === 1);
  cromaModo = 'sin-cupo';
  ok('sin créditos en Croma lo dice', (await pedir({ placa: 'ABC123', polizaId: 1 })).s === 402);
  cromaModo = 'lenta';
  const r5 = await pedir({ placa: 'ABC123', polizaId: 1 });
  ok('espera la consulta que queda en proceso', r5.s === 200 && r5.registro.encontrado === true, JSON.stringify(r5));
  guardado = null;
  const r6 = await pedir({ placa: 'ABC123', polizaId: 1 });
  ok('respeta el tope mensual', r6.s === 429 && /tope/.test(r6.error));

  // Documento de otro propietario
  const otroDoc = { tipo: 'CC', numero: '11.222.333' };
  const ultimoEnviado = () => JSON.parse(llamadas.filter((l) => l.body).at(-1).body).document_number;
  cromaModo = 'ok'; usadas = 0; guardado = null;
  sinTablaGestion = true;
  const n = llamadas.length;
  ok('sin la migración no gasta cupo con otro documento', (await pedir({ placa: 'ABC123', polizaId: 1, propietario: otroDoc })).s === 503 && llamadas.length === n && usadas === 0);
  ok('sin la migración la consulta normal sigue', (await pedir({ placa: 'ABC123', polizaId: 1 })).s === 200);
  sinTablaGestion = false; usadas = 0;
  ok('documento de propietario inválido', (await pedir({ placa: 'ABC123', polizaId: 1, propietario: { tipo: 'CC', numero: '' } })).s === 400);
  cromaModo = 'no-esta';
  const r7 = await pedir({ placa: 'ABC123', polizaId: 1, propietario: { tipo: 'CC', numero: '999888' } });
  ok('un documento equivocado no borra lo encontrado ni se recuerda', r7.registro.encontrado === false && guardado.encontrado === true && gestion.length === 0);
  cromaModo = 'ok'; usadas = 0;
  const r8 = await pedir({ placa: 'ABC123', polizaId: 1, propietario: otroDoc });
  ok('con el propietario correcto guarda y recuerda el documento', r8.s === 200 && ultimoEnviado() === '11222333' && gestion[0].documento === '11222333' && gestion[0].cliente_id === 5);
  guardado = null;
  await pedir({ placa: 'ABC123', polizaId: 1 });
  ok('después consulta con el documento recordado', ultimoEnviado() === '11222333');
} finally {
  fs.rmSync(tmp, { force: true });
}
console.log(`RESULTADO: ${pass} bien, ${fail} mal`);
process.exit(fail ? 1 : 0);
