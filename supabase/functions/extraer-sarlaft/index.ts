// Edge Function: extraer-sarlaft
//
// Recibe un PDF o imagen (base64) de un formulario SARLAFT y devuelve los datos leídos para que el
// usuario los revise antes de guardarlos. No guarda el archivo ni escribe datos de la persona en los
// registros. Solo la usan quienes tengan permiso de registrar en el módulo 'sarlaft'.

import {
  bytesDeBase64,
  CORS_HEADERS,
  jsonError,
  jsonOk,
  llamarGemini,
  MAX_BYTES_ARCHIVO,
  consumirCupoIA,
  MENSAJE_TOPE_IA,
  sesionDeLaPeticion,
} from "../_shared/comun.ts";
import { ESQUEMA, INSTRUCCIONES, limpiar } from "../_shared/sarlaft.ts";
import { recortarPdf } from "../_shared/pdf.ts";

/// Pregunta a la base, con la sesión de quien llama, si puede registrar. Si falla, no.
async function puedeRegistrar(req: Request): Promise<boolean> {
  try {
    const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/nivel_modulo`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
        authorization: req.headers.get("authorization") ?? "",
      },
      body: JSON.stringify({ p_modulo: "sarlaft" }),
    });
    return res.ok && (await res.json()) === "E";
  } catch {
    return false;
  }
}

const MAX_PAGINAS = 12;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonError("Método no permitido.", 405);

  const sesion = await sesionDeLaPeticion(req);
  if (!sesion) return jsonError("Su sesión venció. Inicie sesión de nuevo.", 401);
  if (!(await puedeRegistrar(req))) return jsonError("No tiene permiso para cargar formularios SARLAFT.", 403);

  let body: { fileBase64?: string; mimeType?: string };
  try {
    body = await req.json();
  } catch {
    return jsonError("Petición inválida.", 400);
  }
  const { fileBase64, mimeType } = body;
  if (!fileBase64 || !mimeType) return jsonError("Falta el archivo.", 400);
  if (!["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
    return jsonError("Tipo de archivo no soportado. Use PDF, JPG, PNG o WEBP.", 400);
  }
  if (bytesDeBase64(fileBase64) > MAX_BYTES_ARCHIVO) {
    return jsonError("El archivo pesa más de 15 MB. Use una versión más liviana.", 413);
  }
  if (!(await consumirCupoIA(sesion.id))) return jsonError(MENSAJE_TOPE_IA, 429);

  try {
    // El formulario y sus anexos caben de sobra; evita pagar por un expediente entero subido por error.
    const archivo = mimeType === "application/pdf" ? (await recortarPdf(fileBase64, MAX_PAGINAS)).base64 : fileBase64;
    const resultado = await llamarGemini({
      etiqueta: "extraer-sarlaft",
      instrucciones: INSTRUCCIONES,
      partes: [{ inlineData: { mimeType, data: archivo } }],
      schema: ESQUEMA,
      maxOutputTokens: 8192,
      ocultarContenido: true,
      resolucionAlta: true,
      consumo: {
        usuarioId: sesion.id,
        tipoArchivo: mimeType === "application/pdf" ? "pdf" : "imagen",
        bytes: bytesDeBase64(fileBase64),
      },
    });
    if (!resultado.ok) return jsonError(resultado.error, resultado.status);
    return jsonOk(limpiar(resultado.datos));
  } catch (e) {
    console.error("extraer-sarlaft: error inesperado", e instanceof Error ? e.name : "");
    return jsonError("No se pudo procesar el archivo. Intente de nuevo.", 500);
  }
});
