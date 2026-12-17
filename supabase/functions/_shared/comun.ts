// Código compartido por las Edge Functions de extracción con IA.

import { decodeBase64, encodeBase64 } from "jsr:@std/encoding@1/base64";
import { rescatarJsonTruncado } from "./json_parcial.ts";

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function jsonError(mensaje: string, status: number): Response {
  return new Response(JSON.stringify({ error: mensaje }), {
    status,
    headers: { ...CORS_HEADERS, "content-type": "application/json" },
  });
}

export function jsonOk(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    headers: { ...CORS_HEADERS, "content-type": "application/json" },
  });
}

export { decodeBase64, encodeBase64 };

/// Tamaño máximo del archivo recibido. Un documento de póliza o un reporte
/// de comisiones pesa normalmente menos de 2 MB; el límite evita que un
/// archivo enorme tumbe la función (256 MB de memoria) o dispare el costo.
export const MAX_BYTES_ARCHIVO = 15 * 1024 * 1024;

export function bytesDeBase64(fileBase64: string): number {
  return Math.floor((fileBase64.length * 3) / 4);
}

// ── Sesión ──────────────────────────────────────────────────────────────────

const JWT_SECRET = Deno.env.get("LOGIN_JWT_SECRET");

/// Devuelve el id del usuario si la petición trae el token de una sesión
/// válida (el que firma la función `login`), o null. Con solo la anon key
/// (pública, viaja en la app) NO alcanza: sin esto, cualquiera podía gastar
/// la cuota de Google llamando la función directamente.
export async function usuarioDeLaPeticion(req: Request): Promise<string | null> {
  return (await sesionDeLaPeticion(req))?.id ?? null;
}

/// Igual que [usuarioDeLaPeticion] pero devuelve también el rol que firmó el
/// login en el token (A, S o D).
export async function sesionDeLaPeticion(
  req: Request,
): Promise<{ id: string; rol: string } | null> {
  if (!JWT_SECRET) return null;
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.replace(/^Bearer\s+/i, "");
  const partes = token.split(".");
  if (partes.length !== 3) return null;

  try {
    const clave = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(JWT_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const valido = await crypto.subtle.verify(
      "HMAC",
      clave,
      base64urlABytes(partes[2]) as BufferSource, // solo tipos (TS ≥5.7 distingue ArrayBuffer/SharedArrayBuffer); sin efecto en ejecución
      new TextEncoder().encode(`${partes[0]}.${partes[1]}`),
    );
    if (!valido) return null;

    const payload = JSON.parse(new TextDecoder().decode(base64urlABytes(partes[1])));
    const ahora = Math.floor(Date.now() / 1000);
    if (payload.role !== "authenticated" || typeof payload.exp !== "number" || payload.exp < ahora) {
      return null;
    }
    if (typeof payload.sub !== "string" || !payload.sub) return null;
    const rol = typeof payload.rol_app === "string" ? payload.rol_app.toUpperCase() : "";
    return { id: payload.sub, rol };
  } catch {
    return null;
  }
}

function base64urlABytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  return decodeBase64(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
}

// ── Gemini ──────────────────────────────────────────────────────────────────

const GOOGLE_API_KEY = Deno.env.get("GOOGLE_API_KEY");

/// Configurable sin tocar código (secret GEMINI_MODEL) por si se quiere
/// probar un modelo más barato.
const GEMINI_MODEL = Deno.env.get("GEMINI_MODEL") ?? "gemini-3.6-flash";

/// Cuánto "piensa" el modelo antes de responder (secret GEMINI_THINKING: minimal | low | medium | high).
/// El pensamiento gasta el mismo espacio de salida que la respuesta: si es mucho, el JSON se corta
/// (MAX_TOKENS) y faltan cliente, fechas, etc. Para transcribir un documento basta lo mínimo.
const NIVEL_PENSAMIENTO = Deno.env.get("GEMINI_THINKING") ?? "low";

export type ResultadoGemini =
  | { ok: true; datos: unknown }
  | { ok: false; error: string; status: number };

/// Llama a Gemini pidiendo JSON con el schema dado.
///
/// - Las instrucciones van como systemInstruction y ANTES del archivo: esa
///   parte es idéntica en cada llamada y Gemini la puede cachear (el input
///   cacheado cuesta ~10% del normal).
/// - thinkingLevel bajo (ver NIVEL_PENSAMIENTO): la tarea es transcribir un documento a un schema,
///   no razonar. El "pensamiento" se cobra como tokens de salida, así que
///   bajarlo reduce el costo y el tiempo de respuesta.
/// - La API key va en un header, nunca en la URL (una URL con la key podía
///   terminar en un mensaje de error mostrado al usuario o en los logs).
export async function llamarGemini(opciones: {
  instrucciones: string;
  partes: Record<string, unknown>[];
  schema: unknown;
  maxOutputTokens: number;
  /// Si la IA se queda sin espacio de salida: reintenta una vez con más margen y
  /// otra temperatura (rompe los bucles de repetición) y, si aun así se corta,
  /// devuelve los campos completos que alcanzó a escribir en vez de fallar.
  tolerarTruncado?: boolean;
  /// Uso interno del reintento.
  temperatura?: number;
  esReintento?: boolean;
  etiqueta: string;
  /// Documentos con datos personales delicados: no dejar en los registros nada de lo leído.
  ocultarContenido?: boolean;
  /// Lee las páginas con la mayor resolución (letra a mano, cifras pequeñas). Cuesta más tokens de entrada;
  /// si el modelo no acepta el parámetro, se reintenta sin él.
  resolucionAlta?: boolean;
  /// Para el panel de consumo: quién llamó y qué archivo se leyó.
  consumo?: { usuarioId?: string; tipoArchivo?: string; bytes?: number };
}): Promise<ResultadoGemini> {
  if (!GOOGLE_API_KEY) {
    console.error(`${opciones.etiqueta}: falta el secret GOOGLE_API_KEY`);
    return { ok: false, error: "El servicio de IA no está configurado.", status: 500 };
  }

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

  const pedir = (conThinking: boolean, conResolucion = !!opciones.resolucionAlta) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": GOOGLE_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: opciones.instrucciones }] },
        contents: [{ role: "user", parts: opciones.partes }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: opciones.schema,
          maxOutputTokens: opciones.maxOutputTokens,
          ...(conResolucion ? { mediaResolution: "MEDIA_RESOLUTION_HIGH" } : {}),
          ...(opciones.temperatura != null ? { temperature: opciones.temperatura } : {}),
          ...(conThinking ? { thinkingConfig: { thinkingLevel: NIVEL_PENSAMIENTO } } : {}),
        },
      }),
    });

  const t0 = Date.now();
  const anotar = (estado: string, uso?: Record<string, number | undefined>) =>
    registrarConsumoIA({
      usuarioId: opciones.consumo?.usuarioId,
      funcion: opciones.etiqueta,
      modelo: GEMINI_MODEL,
      tipoArchivo: opciones.consumo?.tipoArchivo,
      bytes: opciones.consumo?.bytes,
      tokensEntrada: uso?.promptTokenCount,
      tokensCache: uso?.cachedContentTokenCount,
      tokensPensamiento: uso?.thoughtsTokenCount,
      tokensSalida: uso?.candidatesTokenCount,
      reintento: !!opciones.esReintento,
      estado,
      ms: Date.now() - t0,
    });

  let res: Response;
  try {
    res = await pedir(true);
    // Si el modelo configurado no acepta thinkingLevel o la resolución alta, se reintenta sin ello
    // en vez de dejar la extracción rota.
    if (res.status === 400 && opciones.resolucionAlta) {
      const detalle = await res.clone().text();
      if (/resolution/i.test(detalle) && !/thinking/i.test(detalle)) {
        console.warn(`${opciones.etiqueta}: el modelo no acepta mediaResolution, se reintenta sin él`);
        res = await pedir(true, false);
      }
    }
    if (res.status === 400) {
      const detalle = await res.clone().text();
      if (/thinking/i.test(detalle)) {
        console.warn(`${opciones.etiqueta}: el modelo no acepta thinkingLevel, se reintenta sin él`);
        res = await pedir(false, !!opciones.resolucionAlta);
      }
    }
  } catch (e) {
    console.error(`${opciones.etiqueta}: error de red con Gemini`, String(e).replace(/key=[^&\s]+/g, "key=***"));
    await anotar("red");
    return { ok: false, error: "No se pudo contactar el servicio de IA. Intente de nuevo.", status: 502 };
  }

  if (!res.ok) {
    const detalle = await res.text();
    // Con contenido sensible solo se anota el estado: el cuerpo del error podría repetir datos del documento.
    console.error(`${opciones.etiqueta}: Gemini ${res.status}`, opciones.ocultarContenido ? "" : detalle.slice(0, 2000));
    await anotar(`http_${res.status}`);
    if (res.status === 429) {
      return { ok: false, error: "Se alcanzó el límite de uso de la IA. Intente de nuevo en un minuto.", status: 429 };
    }
    if (res.status === 402) {
      return {
        ok: false,
        error: "El servicio de IA se quedó sin crédito prepago. Avise al administrador para recargarlo.",
        status: 402,
      };
    }
    if (res.status >= 500) {
      return { ok: false, error: "El servicio de IA no está disponible en este momento. Intente de nuevo.", status: 502 };
    }
    return { ok: false, error: "La IA no pudo procesar este archivo.", status: 502 };
  }

  const data = await res.json();
  const candidato = data.candidates?.[0];
  const finishReason = candidato?.finishReason;
  const uso = data.usageMetadata ?? {};
  await anotar(finishReason ?? "sin_estado", uso);
  console.log(
    `${opciones.etiqueta}: modelo=${GEMINI_MODEL} finish=${finishReason} ` +
      `entrada=${uso.promptTokenCount ?? "?"} cache=${uso.cachedContentTokenCount ?? 0} ` +
      `pensamiento=${uso.thoughtsTokenCount ?? 0} salida=${uso.candidatesTokenCount ?? "?"}`,
  );

  // Solo las partes de respuesta (no las de "pensamiento").
  const texto = (candidato?.content?.parts ?? [])
    .filter((p: { thought?: boolean; text?: string }) => !p.thought && typeof p.text === "string")
    .map((p: { text: string }) => p.text)
    .join("");

  // Diagnóstico: una póliza cabe en ~1.000 tokens de salida. Si sale mucho más, se deja en el log
  // cómo empieza y cómo termina el texto (suele ser un bucle de repeticiones o de espacios).
  if (!opciones.ocultarContenido && (finishReason === "MAX_TOKENS" || (uso.candidatesTokenCount ?? 0) > 3000)) {
    console.warn(
      `${opciones.etiqueta}: salida muy larga (${uso.candidatesTokenCount ?? "?"} tokens, ${texto.length} caracteres) ` +
        `inicio=${JSON.stringify(texto.slice(0, 300))} fin=${JSON.stringify(texto.slice(-300))}`,
    );
  }

  if (finishReason === "MAX_TOKENS") {
    console.warn(`${opciones.etiqueta}: MAX_TOKENS (largo del texto=${texto.length}, reintento=${!!opciones.esReintento})`);
    if (opciones.tolerarTruncado) {
      if (!opciones.esReintento) {
        const r = await llamarGemini({
          ...opciones,
          esReintento: true,
          temperatura: 0.4,
          maxOutputTokens: opciones.maxOutputTokens * 2,
        });
        if (r.ok) return r;
      }
      const parcial = rescatarJsonTruncado(texto);
      if (parcial && Object.keys(parcial).length >= 3) {
        console.warn(`${opciones.etiqueta}: se rescataron ${Object.keys(parcial).length} campos del JSON cortado`);
        return {
          ok: true,
          datos: {
            ...parcial,
            aviso_lectura:
              "La lectura se cortó antes de terminar: revise con cuidado los últimos datos contra el documento.",
          },
        };
      }
      return {
        ok: false,
        error: "No se pudo leer este documento. Intente de nuevo; si sigue igual, digítelo a mano.",
        status: 422,
      };
    }
    return {
      ok: false,
      error: "El documento es demasiado largo para leerlo de una vez. Divídalo en partes más pequeñas.",
      status: 422,
    };
  }
  if (!texto) {
    return {
      ok: false,
      error: "La IA no devolvió datos de este archivo. Pruebe con otro archivo o uno más nítido.",
      status: 422,
    };
  }

  try {
    return { ok: true, datos: JSON.parse(texto) };
  } catch {
    console.error(`${opciones.etiqueta}: JSON inválido (finish=${finishReason}, largo=${texto.length})`);
    return { ok: false, error: "La respuesta de la IA llegó incompleta. Intente de nuevo.", status: 502 };
  }
}

// ── Registro de consumo (panel del administrador) ───────────────────────────

/// Guarda una fila en consumo_ia (ver migración 20261110090000). Nunca falla ni
/// retrasa de más: si la tabla aún no existe o hay un error de red, solo avisa
/// en el log y la lectura sigue normal.
export async function registrarConsumoIA(f: {
  usuarioId?: string;
  funcion: string;
  modelo: string;
  tipoArchivo?: string;
  bytes?: number;
  tokensEntrada?: number;
  tokensCache?: number;
  tokensPensamiento?: number;
  tokensSalida?: number;
  reintento: boolean;
  estado: string;
  ms: number;
}): Promise<void> {
  const url = Deno.env.get("SUPABASE_URL");
  const clave = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !clave) return;
  try {
    const res = await fetch(`${url}/rest/v1/consumo_ia`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        apikey: clave,
        authorization: `Bearer ${clave}`,
        prefer: "return=minimal",
      },
      body: JSON.stringify({
        usuario_id: f.usuarioId && /^\d+$/.test(f.usuarioId) ? Number(f.usuarioId) : null,
        funcion: f.funcion,
        modelo: f.modelo,
        tipo_archivo: f.tipoArchivo ?? null,
        bytes: f.bytes ?? null,
        tokens_entrada: f.tokensEntrada ?? null,
        tokens_cache: f.tokensCache ?? null,
        tokens_pensamiento: f.tokensPensamiento ?? null,
        tokens_salida: f.tokensSalida ?? null,
        reintento: f.reintento,
        estado: f.estado,
        ms: f.ms,
      }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) console.warn(`registrarConsumoIA: ${res.status}, no se guardó`);
  } catch (e) {
    console.warn("registrarConsumoIA: error, no se guardó", String(e).slice(0, 120));
  }
}

// ── Tope diario de lecturas con IA ──────────────────────────────────────────

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

/// Lecturas con IA permitidas por usuario y día (secret IA_TOPE_DIARIO).
/// Una carga masiva fuerte son ~50 archivos; el tope solo frena abusos o
/// bucles, no el trabajo normal.
export const TOPE_IA_DIARIO = Number(Deno.env.get("IA_TOPE_DIARIO") ?? "400") || 400;

/// Cuenta una lectura con IA del usuario y dice si todavía está dentro del
/// tope del día (ver ia_consumir en la migración 20261014090000). Si el
/// contador no está disponible (migración sin correr, red) deja pasar: el
/// tope es una protección, no puede tumbar el trabajo.
export async function consumirCupoIA(usuarioId: string): Promise<boolean> {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !/^\d+$/.test(usuarioId)) return true;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/ia_consumir`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        apikey: SERVICE_ROLE_KEY,
        authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      },
      body: JSON.stringify({ p_usuario: Number(usuarioId), p_tope: TOPE_IA_DIARIO }),
    });
    if (!res.ok) {
      console.warn(`consumirCupoIA: ${res.status}, se deja pasar`);
      return true;
    }
    return (await res.json()) === true;
  } catch (e) {
    console.warn("consumirCupoIA: error, se deja pasar", String(e).slice(0, 120));
    return true;
  }
}

export const MENSAJE_TOPE_IA =
  "Se alcanzó el límite diario de lecturas con IA. Intente mañana o avise al administrador.";
