// Lógica pura de la consulta del RUNT (se prueba en supabase/tests/runt).

/** Placa en mayúsculas y sin espacios ni guiones; null si no parece una placa. */
export function normalizarPlaca(v: unknown): string | null {
  const p = String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^([A-Z]{3}[0-9]{2}[0-9A-Z]|[RS][0-9]{5})$/.test(p) ? p : null;
}

const TIPOS = ["CC", "CE", "TI", "RC", "PA", "NIT", "PPT"];

/** Documento como lo pide Croma: sin puntos ni ceros a la izquierda y el NIT sin dígito de verificación. */
export function documentoParaRunt(tipo: unknown, doc: unknown): { tipo: string; numero: string } | null {
  let t = String(tipo ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  if (!TIPOS.includes(t)) t = t.includes("NIT") ? "NIT" : "CC";
  let texto = String(doc ?? "").trim();
  if (t === "NIT") texto = texto.split("-")[0];
  let n = texto.toUpperCase().replace(/[^A-Z0-9]/g, "");
  // NIT escrito de corrido con su dígito de verificación (9 + 1).
  if (t === "NIT" && /^[89][0-9]{9}$/.test(n)) n = n.slice(0, 9);
  n = n.replace(/^0+/, "");
  return n.length >= 3 && n.length <= 30 ? { tipo: t, numero: n } : null;
}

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

/** ¿Sirve lo ya guardado, sin gastar otra consulta? */
export function sirveGuardado(r: { encontrado: boolean; soat_vence: string | null; consultado_en: string }, hoy: Date): boolean {
  const dias = (hoy.getTime() - new Date(r.consultado_en).getTime()) / 86_400_000;
  if (r.encontrado && r.soat_vence) {
    const faltan = (new Date(`${r.soat_vence}T00:00:00`).getTime() - hoy.getTime()) / 86_400_000;
    // SOAT con tiempo: no se vuelve a preguntar. Por vencer o vencido: una vez cada semana como mucho.
    return faltan > 45 || dias < 7;
  }
  return dias < 20;
}
