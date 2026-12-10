// Prueba de la limpieza de datos y de los permisos de la Edge Function "extraer-sarlaft", con la IA y
// la base SIMULADAS y datos inventados. Cómo correrla: node --experimental-strip-types lectura.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const FUNC = path.join(AQUI, '../../functions');
const comun = pathToFileURL(path.join(FUNC, '_shared/sarlaft.ts')).href;
const { limpiar } = await import(comun);

let pass = 0, fail = 0;
const ok = (nombre, cond) => { if (cond) { pass++; console.log('  PASS', nombre); } else { fail++; console.log('  FAIL', nombre); } };

const r = limpiar({
  es_sarlaft: true, persona_juridica: false, numero_documento: '1.234.567', nombres: '  ANA   MARIA ', cargo: 'N.A.',
  fecha_diligenciamiento: '2026-04-20', fecha_nacimiento: '1990-02-31', activos: 60000000, pasivos: -1, ingresos_mensuales: '4',
  es_pep: false, vivienda_propia: 'si', campos_dudosos: ['nombres', 'inventado', 'nombres'], otro: 'x',
});
ok('documento sin puntos y textos recortados', r.numero_documento === '1234567' && r.nombres === 'ANA MARIA' && r.cargo === null);
ok('fechas imposibles quedan vacías', r.fecha_diligenciamiento === '2026-04-20' && r.fecha_nacimiento === null);
ok('cifras y sí/no solo con el tipo correcto', r.activos === 60000000 && r.pasivos === null && r.ingresos_mensuales === null && r.es_pep === false && r.vivienda_propia === null);
ok('solo campos conocidos', !('otro' in r) && r.campos_dudosos.join() === 'nombres');
const t = limpiar({ productos_extranjero: [{ entidad: ' BANCO  X ', monto: '$0', otra: 'x' }, { monto: '$0' }, {}, 'texto'], personas_pep: 'no' });
ok('cuadros: solo columnas conocidas y sin filas vacías', JSON.stringify(t.productos_extranjero) === '[{"entidad":"BANCO X","monto":"$0"}]' && t.personas_pep.length === 0);
ok('respuesta vacía no rompe', limpiar(null).es_sarlaft === false);

let atender, nivel = 'E', llamadasIA = 0, opcionesIA = null;
globalThis.Deno = { env: { get: () => 'x' }, serve: (h) => { atender = h; } };
globalThis.__ia = async (o) => { llamadasIA++; opcionesIA = o; return { ok: true, datos: { es_sarlaft: true, persona_juridica: false } }; };
globalThis.fetch = async () => new Response(JSON.stringify(nivel));
const fuente = fs.readFileSync(path.join(FUNC, 'extraer-sarlaft/index.ts'), 'utf8')
  .replace(/import \{\r?\n  bytesDeBase64,[\s\S]*?"\.\.\/_shared\/comun\.ts";/, `const CORS_HEADERS = {};
const jsonError = (m: string, s: number) => new Response(JSON.stringify({ error: m }), { status: s });
const jsonOk = (d: unknown) => new Response(JSON.stringify(d));
const bytesDeBase64 = (s: string) => s.length;
const MAX_BYTES_ARCHIVO = 100, MENSAJE_TOPE_IA = 'tope';
const consumirCupoIA = async (_: string) => true;
const sesionDeLaPeticion = async (_: Request) => ({ id: '1', rol: 'D' });
const llamarGemini = (o: unknown) => (globalThis as any).__ia(o);`)
  .replace('"../_shared/sarlaft.ts"', JSON.stringify(comun));
const tmp = path.join(AQUI, '_tmp_lectura.ts');
fs.writeFileSync(tmp, fuente);
try {
  await import(pathToFileURL(tmp));
  const pedir = () => atender(new Request('http://f', { method: 'POST', body: JSON.stringify({ fileBase64: 'abc', mimeType: 'application/pdf' }) }));
  nivel = 'V';
  ok('con solo "ver" no lee archivos', (await pedir()).status === 403 && llamadasIA === 0);
  nivel = 'E';
  const res = await pedir();
  ok('con "registrar" lee', res.status === 200 && (await res.json()).es_sarlaft === true);
  ok('no deja el contenido en los registros', opcionesIA.ocultarContenido === true);
} finally {
  fs.rmSync(tmp, { force: true });
}
console.log(`RESULTADO: ${pass} bien, ${fail} mal`);
process.exit(fail ? 1 : 0);
