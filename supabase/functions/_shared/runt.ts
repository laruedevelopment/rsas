// Lógica pura de la consulta del RUNT (se prueba en supabase/tests/runt).

/** Placa en mayúsculas y sin espacios ni guiones; null si no parece una placa. */
export function normalizarPlaca(v: unknown): string | null {
  const p = String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^([A-Z]{3}[0-9]{2}[0-9A-Z]|[RS][0-9]{5})$/.test(p) ? p : null;
}

const TIPOS = ["CC", "CE", "TI", "RC", "PA", "NIT", "PPT"];

/** Dígito de verificación de un NIT (algoritmo de la DIAN). */
export function digitoVerificacion(base: string): string {
  const pesos = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];
  const suma = [...base].reverse().reduce((s, d, i) => s + Number(d) * (pesos[i] ?? 0), 0);
  const r = suma % 11;
  return String(r > 1 ? 11 - r : r);
}

/** Separa un NIT en número y dígito de verificación; si no lo trae escrito, se calcula. */
function partirNit(texto: string): { base: string; dv: string } | null {
  const conSeparador = texto.match(/^(.*\d)\s*[-\u2013\s]\s*(\d)$/);
  if (conSeparador) {
    const base = conSeparador[1].replace(/\D/g, "").replace(/^0+/, "");
    if (base.length >= 6) return { base, dv: conSeparador[2] };
  }
  const n = texto.replace(/\D/g, "").replace(/^0+/, "");
  if (n.length < 3) return null;
  const resto = n.slice(0, -1), ultimo = n.slice(-1);
  // Escrito de corrido: 10 dígitos que empiezan en 8 o 9, o un número cuyo último dígito verifica el resto.
  // Nueve dígitos que empiezan en 8 o 9 son el NIT de una empresa sin su dígito.
  const traeDv = /^[89]\d{9}$/.test(n) || (n.length >= 9 && !/^[89]\d{8}$/.test(n) && digitoVerificacion(resto) === ultimo);
  return traeDv ? { base: resto, dv: ultimo } : { base: n, dv: digitoVerificacion(n) };
}

export interface DocumentoRunt {
  tipo: string;
  numero: string;
  /** Solo NIT: el mismo número sin el dígito de verificación, por si con él no aparece. */
  alterno?: string;
}

/**
 * Documento para consultar: sin puntos, guiones ni espacios, ni ceros a la izquierda. En el NIT el
 * dígito de verificación hace parte del número.
 */
export function documentoParaRunt(tipo: unknown, doc: unknown): DocumentoRunt | null {
  let t = String(tipo ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  if (!TIPOS.includes(t)) t = t.includes("NIT") ? "NIT" : "CC";
  const texto = String(doc ?? "").trim();
  if (t === "NIT") {
    const nit = partirNit(texto);
    const numero = nit ? nit.base + nit.dv : "";
    return nit && numero.length <= 30 ? { tipo: t, numero, alterno: nit.base } : null;
  }
  const n = texto.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^0+/, "");
  return n.length >= 3 && n.length <= 30 ? { tipo: t, numero: n } : null;
}

/** ¿Una póliza de este ramo o producto asegura un vehículo? (los SOAT y recordatorios no cuentan). */
export function esPolizaDeVehiculo(ramo: unknown, producto: unknown): boolean {
  const t = `${ramo ?? ""} ${producto ?? ""}`.toUpperCase();
  return /LIVIANOS|PESADOS|AUTOM|MOTO/.test(t) && !/SOAT|RECORDATORIO/.test(t);
}

/** Con más de estos días por delante el SOAT está vigente y no hace falta consultar. */
export const DIAS_SOAT_VIGENTE = 45;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {});
const lista = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const txt = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);

/** AAAA-MM-DD (acepta también DD/MM/AAAA); null si no es una fecha. */
export function fechaIso(v: unknown): string | null {
  const t = String(v ?? "").trim();
  const dmy = t.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null;
}

const porVencimiento = (a: Obj, b: Obj) => (fechaIso(b.expiry_date) ?? "").localeCompare(fechaIso(a.expiry_date) ?? "");

/** Solo los campos que sirven para vender y expedir: no se guarda lo demás. */
const CAMPOS_VEHICULO = [
  "registration_status", "service_type", "vehicle_class", "classification", "body_type", "brand", "line", "model_year",
  "color", "fuel_type", "engine_displacement", "doors", "total_passengers", "seated_passengers", "load_capacity",
  "gross_weight", "vin", "engine_number", "chassis_number", "traffic_authority", "registration_date", "has_liens", "has_pledges",
];

export interface FichaRunt {
  encontrado: boolean;
  soat_vence: string | null;
  soat_aseguradora: string | null;
  soat_numero: string | null;
  rtm_vence: string | null;
  datos: Obj;
}

export function extraerFicha(data: unknown): FichaRunt {
  const d = obj(data);
  const encontrado = d.found === true;
  const soats = lista(d.soat_policies).filter((s) => fechaIso(s.expiry_date)).sort(porVencimiento);
  const rtms = lista(d.inspections).filter((s) => fechaIso(s.expiry_date)).sort(porVencimiento);
  const v = obj(d.vehicle);
  const vehiculo: Obj = {};
  for (const k of CAMPOS_VEHICULO) if (v[k] !== null && v[k] !== undefined && v[k] !== "") vehiculo[k] = v[k];
  const soat = soats[0];
  const datos: Obj = !encontrado ? {} : {
    vehiculo,
    soat: soats.slice(0, 3).map((s) => ({
      numero: txt(s.policy_number), aseguradora: txt(s.insurer), inicio: fechaIso(s.start_date), vence: fechaIso(s.expiry_date), estado: txt(s.status),
    })),
    rtm: rtms.slice(0, 2).map((s) => ({ vence: fechaIso(s.expiry_date), centro: txt(s.center_name), estado: txt(s.status) })),
    rc: lista(d.civil_liability).sort(porVencimiento).slice(0, 4).map((s) => ({
      numero: txt(s.policy_number), aseguradora: txt(s.insurer), vence: fechaIso(s.expiry_date), vigente: s.is_current === true,
    })),
    prendas: lista(d.pledges).slice(0, 4).map((s) => ({ acreedor: txt(s.creditor), fecha: fechaIso(s.registered_date) })),
    limitaciones: lista(d.ownership_limitations).slice(0, 4).map((s) => ({
      tipo: txt(s.limitation_type), entidad: txt(s.legal_entity), fecha: fechaIso(s.issue_date),
    })),
    tarjeta_operacion: d.operation_card
      ? { empresa: txt(obj(d.operation_card).affiliating_company), modalidad: txt(obj(d.operation_card).transport_modality), vence: fechaIso(obj(d.operation_card).expiry_date) }
      : null,
    blindaje: obj(d.armoring).is_armored === true ? { nivel: txt(obj(d.armoring).level) } : null,
  };
  return {
    encontrado,
    soat_vence: encontrado && soat ? fechaIso(soat.expiry_date) : null,
    soat_aseguradora: encontrado && soat ? txt(soat.insurer) : null,
    soat_numero: encontrado && soat ? txt(soat.policy_number) : null,
    rtm_vence: encontrado && rtms[0] ? fechaIso(rtms[0].expiry_date) : null,
    datos,
  };
}

/** Si alguien pide consultar de nuevo, solo se reutiliza lo consultado hace menos de esto (doble clic, reintentos). */
export const MINUTOS_REPETIR = 15;

/**
 * ¿Sirve lo ya guardado, sin gastar otra consulta?
 * - Consulta pedida a mano ([forzado]): solo si es de hace muy poco; si no, se consulta de verdad.
 * - SOAT con más de 45 días por delante: no cambia, no se vuelve a preguntar.
 * - SOAT por vencer o vencido, o vehículo sin SOAT conocido (puede haber comprado uno): una vez al día.
 * - Vehículo no encontrado: cada 20 días.
 */
export function sirveGuardado(r: { encontrado: boolean; soat_vence: string | null; consultado_en: string }, hoy: Date, forzado = false): boolean {
  const horas = (hoy.getTime() - new Date(r.consultado_en).getTime()) / 3_600_000;
  if (forzado) return horas < MINUTOS_REPETIR / 60;
  if (!r.encontrado) return horas < 20 * 24;
  if (r.soat_vence) {
    const faltan = (new Date(`${r.soat_vence}T00:00:00`).getTime() - hoy.getTime()) / 86_400_000;
    if (faltan > 45) return true;
  }
  return horas < 24;
}
