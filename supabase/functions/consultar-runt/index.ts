// Edge Function: consultar-runt
//
// Consulta un vehículo en el RUNT (por medio de Croma) con la placa y el documento del cliente
// de la póliza, y guarda la ficha. La llave de Croma vive solo aquí (secreto CROMA_API_KEY).
// Cada consulta gasta cupo: hay tope mensual (secreto RUNT_TOPE_MENSUAL, por defecto 100) y lo
// ya consultado se reutiliza. Solo el Administrador, salvo la consulta automática al guardar una
// póliza nueva de vehículo (cualquier usuario, solo sobre pólizas recién creadas).

import { CORS_HEADERS, jsonError, jsonOk, sesionDeLaPeticion } from "../_shared/comun.ts";
import { DIAS_SOAT_VIGENTE, MINUTOS_REPETIR, documentoParaRunt, esPolizaDeVehiculo, extraerFicha, normalizarPlaca, sirveGuardado } from "../_shared/runt.ts";

const CROMA = "https://api.croma.run";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CROMA_KEY = Deno.env.get("CROMA_API_KEY") ?? "";
const TOPE = Number(Deno.env.get("RUNT_TOPE_MENSUAL") ?? "100") || 100;
const PLAZO_MS = 100_000;

async function base(ruta: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${ruta}`, {
    ...init,
    headers: { apikey: SERVICE_ROLE_KEY, authorization: `Bearer ${SERVICE_ROLE_KEY}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`base ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

const cerrarConsulta = (id: number, estado: "O" | "N" | "T" | "E", detalle: string | null = null) =>
  base(`runt_consultas?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ estado, detalle, ffin: new Date().toISOString() }) })
    .catch((e) => console.error("consultar-runt: no se cerró la consulta", e));

/**
 * Deja un solo recordatorio de SOAT con la fecha del RUNT. Si algo falla (o la migración no está)
 * la consulta sigue igual: solo no habrá recordatorio.
 */
const recordar = (polizaId: number, placa: string, vence: unknown, usuario: number) =>
  typeof vence !== "string" || !vence
    ? Promise.resolve(null)
    : base("rpc/soat_recordatorio_guardar", { method: "POST", body: JSON.stringify({ p_poliza_id: polizaId, p_placa: placa, p_vence: vence, p_usuario: usuario }) })
      .then((r) => r.json())
      .catch((e) => {
        console.error("consultar-runt: no se guardó el recordatorio", e);
        return null;
      });

class ErrorCroma extends Error {
  estado: "E" | "T";
  http: number;
  constructor(estado: "E" | "T", mensaje: string, http: number) {
    super(mensaje);
    this.estado = estado;
    this.http = http;
  }
}

type Respuesta = { data?: unknown; job?: { status?: string; status_url?: string }; error?: { code?: string; message?: string } | null };

function mensajeDe(status: number, cuerpo: Respuesta): string {
  if (status === 401) return "La llave de Croma no es válida.";
  if (status === 402) return "Se acabaron los créditos de Croma de este período.";
  if (status === 429) return "Croma pide esperar un momento. Intente de nuevo en un minuto.";
  if (status >= 500) return "El RUNT no respondió. No se gastó cupo; intente más tarde.";
  return `Croma no aceptó la consulta (${cuerpo.error?.code ?? status}).`;
}

async function consultarCroma(placa: string, tipo: string, numero: string): Promise<unknown> {
  const inicio = Date.now();
  // Mismo bloque de tiempo que la regla de reutilizar lo guardado: reintentar en esos minutos no cobra
  // dos veces, pero una consulta de otro día (o de unas horas después) es un trabajo nuevo y trae datos nuevos.
  const bloque = Math.floor(Date.now() / (MINUTOS_REPETIR * 60_000));
  const auth = { Authorization: `Bearer ${CROMA_KEY}`, "Content-Type": "application/json" };
  let res: Response;
  try {
    res = await fetch(`${CROMA}/co/runt/vehicle-by-plate/v1`, {
      method: "POST",
      // La misma clave devuelve el mismo trabajo mientras dure el bloque de tiempo.
      headers: { ...auth, Prefer: "wait=50", "Idempotency-Key": `segurapp-${placa}-${numero}-${bloque}` },
      body: JSON.stringify({ plate: placa, document_number: numero, document_type: tipo }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new ErrorCroma("T", "Croma no respondió a tiempo. Intente de nuevo en unos minutos.", 504);
  }
  let cuerpo = await res.json().catch(() => ({})) as Respuesta;
  if (res.status !== 200 && res.status !== 202) throw new ErrorCroma("E", mensajeDe(res.status, cuerpo), res.status === 402 ? 402 : 502);
  if (res.status === 200 && !cuerpo.job) return cuerpo.data;
  // La consulta sigue en proceso: se pregunta hasta que termine o se acabe el plazo.
  while (cuerpo.job) {
    const estado = cuerpo.job.status;
    if (estado === "completed") return cuerpo.data;
    if (estado === "failed" || estado === "canceled" || estado === "expired") {
      throw new ErrorCroma("E", "El RUNT no pudo responder esta consulta. No se gastó cupo; intente más tarde.", 502);
    }
    const url = cuerpo.job.status_url ?? "";
    if (!url.startsWith(`${CROMA}/jobs/`) || Date.now() - inicio > PLAZO_MS) break;
    await new Promise((r) => setTimeout(r, 2500));
    const p = await fetch(url, { headers: auth, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!p || !p.ok) continue;
    cuerpo = await p.json().catch(() => cuerpo) as Respuesta;
  }
  throw new ErrorCroma("T", "La consulta sigue en proceso en el RUNT. Intente de nuevo en unos minutos.", 504);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonError("Método no permitido.", 405);

  const sesion = await sesionDeLaPeticion(req);
  if (!sesion) return jsonError("Su sesión no es válida o ya venció. Inicie sesión de nuevo.", 401);

  let body: { placa?: string; polizaId?: number; forzar?: boolean; automatica?: boolean; propietario?: { tipo?: string; numero?: string } };
  try {
    body = await req.json();
  } catch {
    return jsonError("Petición inválida.", 400);
  }
  const automatica = body.automatica === true;
  if (sesion.rol !== "A" && !automatica) return jsonError("Solo el administrador puede consultar el RUNT.", 403);
  if (!CROMA_KEY) return jsonError("Falta guardar la llave de Croma (secreto CROMA_API_KEY).", 503);
  // La automática no escoge documento ni obliga a repetir.
  if (automatica) {
    body.propietario = undefined;
    body.forzar = false;
  }
  const placa = normalizarPlaca(body.placa);
  const polizaId = Number(body.polizaId);
  if (!placa || !Number.isInteger(polizaId) || polizaId <= 0) return jsonError("Falta la placa o la póliza.", 400);

  try {
    // La placa debe ser de esa póliza. El documento sale de la base: el del cliente, o el del
    // propietario si ya se guardó. Solo el administrador puede escribir uno distinto.
    const [p] = await (await base(`vw_polizas_busqueda?id=eq.${polizaId}&select=bien_asegurado,obs_poliza,tipodoc_cliente,doc_cliente,cliente_id,nombre_ramo,nombre_prod,fcreado`)).json();
    if (!p) return jsonError("La póliza no existe.", 404);
    const textoPoliza = `${p.bien_asegurado ?? ""} ${p.obs_poliza ?? ""}`.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!textoPoliza.includes(placa)) return jsonError("Esa placa no está en la póliza.", 400);

    const clienteId = Number(p.cliente_id) || null;

    if (automatica) {
      // Margen amplio: fcreado puede venir sin zona horaria.
      const horas = (Date.now() - Date.parse(String(p.fcreado))) / 3_600_000;
      if (!(horas < 48)) return jsonError("La consulta automática es solo para pólizas recién creadas.", 403);
      if (!esPolizaDeVehiculo(p.nombre_ramo, p.nombre_prod)) return jsonOk({ omitida: "no_vehiculo" });
      const limite = new Date(Date.now() + DIAS_SOAT_VIGENTE * 86_400_000).toISOString().slice(0, 10);
      // SOAT vigente ya conocido: el registrado al mismo cliente o el que dijo antes el RUNT.
      const soats: { bien_asegurado: string | null; ffin_poliza: string }[] = clienteId
        ? await (await base(`vw_polizas_busqueda?cliente_id=eq.${clienteId}&estado_poliza_id=neq.A&ffin_poliza=gt.${limite}&or=(nombre_ramo.ilike.*SOAT*,nombre_prod.ilike.*SOAT*)&select=bien_asegurado,ffin_poliza`)).json()
        : [];
      const [conocido] = await (await base(`vehiculos_runt?placa=eq.${placa}&select=soat_vence`)).json();
      const fechas = soats
        .filter((s) => String(s.bien_asegurado ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").includes(placa))
        .map((s) => String(s.ffin_poliza).slice(0, 10));
      if (conocido?.soat_vence > limite) fechas.push(conocido.soat_vence);
      if (fechas.length) return jsonOk({ omitida: "soat_vigente", soatVence: fechas.sort().at(-1) });
    }
    // null si la tabla todavía no existe: se sigue con el documento del cliente.
    const gestion: { tipo_documento: string | null; documento: string | null }[] | null = clienteId
      ? await base(`runt_gestion?placa=eq.${placa}&cliente_id=eq.${clienteId}&select=tipo_documento,documento,descartado`)
        .then((r) => r.json()).catch(() => null)
      : null;

    // Un vehículo descartado no genera recordatorios.
    const sinRecordatorio = (gestion?.[0] as { descartado?: boolean } | undefined)?.descartado === true;
    const otro = body.propietario ? documentoParaRunt(body.propietario.tipo, body.propietario.numero) : null;
    if (body.propietario) {
      if (!otro) return jsonError("El documento del propietario no es válido.", 400);
      // Se revisa antes de consultar: no gastar cupo si luego no se puede recordar el documento.
      if (gestion === null) return jsonError("Para consultar con otro documento falta aplicar la migración runt_gestion.", 503);
    }
    const recordado = gestion?.[0]?.documento ? documentoParaRunt(gestion[0].tipo_documento, gestion[0].documento) : null;
    const doc = otro ?? recordado ?? documentoParaRunt(p.tipodoc_cliente, p.doc_cliente);
    if (!doc) return jsonError("El cliente de la póliza no tiene un documento válido.", 400);

    const [guardado] = await (await base(`vehiculos_runt?placa=eq.${placa}&select=*`)).json();
    // Lo encontrado vale con cualquiera de las dos formas del NIT; un "no encontrado" solo si ya
    // se consultó con el dígito de verificación.
    const mismoDocumento = guardado && (guardado.documento === doc.numero || (guardado.encontrado && guardado.documento === doc.alterno));
    if (mismoDocumento && sirveGuardado(guardado, new Date(), body.forzar === true)) {
      const recordatorio = sinRecordatorio ? null : await recordar(polizaId, placa, guardado.soat_vence, Number(sesion.id));
      return jsonOk({ registro: guardado, guardado: true, recordatorio });
    }

    // NIT: primero con el dígito de verificación y, si no aparece, sin él (como lo describe Croma).
    // Si antes respondió sin el dígito, se empieza por ahí para no gastar dos consultas.
    const formas = doc.alterno ? [doc.numero, doc.alterno] : [doc.numero];
    if (formas.length > 1 && guardado?.encontrado && guardado.documento === doc.alterno) formas.reverse();

    let datos: unknown;
    let ficha = extraerFicha(null);
    let usado = doc.numero;
    for (const [intento, numero] of formas.entries()) {
      const id = await (await base("rpc/runt_reservar_cupo", { method: "POST", body: JSON.stringify({ p_usuario: Number(sesion.id), p_placa: placa, p_tope: TOPE }) })).json();
      if (id === null) return jsonError(`Se llegó al tope de ${TOPE} consultas del mes.`, 429);
      if (id === 0) return jsonError("Esa placa se está consultando en este momento.", 409);
      try {
        datos = await consultarCroma(placa, doc.tipo, numero);
      } catch (e) {
        const err = e instanceof ErrorCroma ? e : new ErrorCroma("E", "No se pudo consultar el RUNT.", 502);
        await cerrarConsulta(id, err.estado, err.message);
        return jsonError(err.message, err.http);
      }
      const leida = extraerFicha(datos);
      await cerrarConsulta(id, leida.encontrado ? "O" : "N");
      // Solo nombres de campos y la forma usada, nunca los valores.
      console.log(`consultar-runt: encontrado=${leida.encontrado} tipo=${doc.tipo} intento=${intento + 1} con_dv=${doc.alterno ? numero !== doc.alterno : "-"} campos=${Object.keys((datos ?? {}) as object).join(",")}`);
      ficha = leida;
      if (leida.encontrado) {
        usado = numero;
        break;
      }
    }

    const registro = {
      placa,
      ...ficha,
      consultado_en: new Date().toISOString(),
      usuario_id: Number(sesion.id),
      tipo_documento: doc.tipo,
      documento: usado,
    };
    // Un documento de propietario equivocado no borra una ficha que ya se había encontrado.
    if (!(otro && !ficha.encontrado && guardado?.encontrado)) {
      await base("vehiculos_runt?on_conflict=placa", { method: "POST", headers: { prefer: "resolution=merge-duplicates" }, body: JSON.stringify(registro) });
    }
    if (otro && ficha.encontrado) {
      await base("runt_gestion?on_conflict=placa,cliente_id", {
        method: "POST",
        headers: { prefer: "resolution=merge-duplicates" },
        body: JSON.stringify({ placa, cliente_id: clienteId, tipo_documento: otro.tipo, documento: usado, usuario_id: Number(sesion.id), fecha: new Date().toISOString() }),
      });
    }
    const recordatorio = sinRecordatorio || !ficha.encontrado ? null : await recordar(polizaId, placa, ficha.soat_vence, Number(sesion.id));
    return jsonOk({ registro, guardado: false, recordatorio });
  } catch (e) {
    console.error("consultar-runt: error inesperado", e);
    return jsonError("No se pudo completar la consulta. Revise que la migración del RUNT esté aplicada.", 500);
  }
});
