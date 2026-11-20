-- Agrega la columna "origen" (manual / ia / masiva) al final de la vista vw_polizas_busqueda,
-- para mostrarla y filtrarla en las listas, el tablero y el Excel.
--
-- Solo se AGREGA una columna al final: el resto de la vista queda idéntico (mismas columnas,
-- mismo orden, mismos cruces). Las opciones de la vista (por ejemplo security_invoker) se leen de
-- la base y se conservan, porque "create or replace view" las borraría si no se repiten.
-- Requiere antes la migración 20261119140000_poliza_origen.sql (columna polizas.origen).

do $$
declare
  v_opts text[];
  v_with text := '';
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'polizas' and column_name = 'origen'
  ) then
    raise exception 'Falta la columna polizas.origen: ejecute primero 20261119140000_poliza_origen.sql.';
  end if;

  select c.reloptions into v_opts
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = 'vw_polizas_busqueda';
  if v_opts is not null then
    v_with := ' with (' || array_to_string(v_opts, ', ') || ')';
  end if;

  execute 'create or replace view public.vw_polizas_busqueda' || v_with || $v$ as
 SELECT p.id,
    p.nro_poliza,
    p.cliente_id,
    p.asesor_id,
    p.ramo_id,
    p.producto_id,
    p.fexp_poliza,
    p.fini_poliza,
    p.ffin_poliza,
    p.prima_poliza,
    p.valor_poliza,
    p.bien_asegurado,
    p.obs_poliza,
    p.fcreado,
    p.fultmod,
    p.vlraseg_poliza,
    p.porccom_poliza,
    p.vlrbasecom_poliza,
    p.intermediario_id,
    p.porcom_agencia,
    p.vlrcom_poliza,
    p.vlrcomfija_poliza,
    p.porcomadic_poliza,
    p.vlrcomadic_poliza,
    p.porcom_asesor1,
    p.agencia_id,
    p.forma_pago_id,
    p.estado_poliza_id,
    p.vlrprimapagada_poliza,
    p.asesor2_id,
    p.porcom_asesor2,
    p.asesor3_id,
    p.porcom_asesor3,
    p.asesorad_id,
    p.porcom_asesorad,
    p.agenciaad_id,
    p.porcom_agenciaad,
    p.fechareg,
    p.horareg,
    p.norecordar,
    p.formaexp_id,
    p.aseg_id,
    p.usuario_id,
    c.nombre_cliente,
    c.doc_cliente,
    a.nombre_asesor,
    r.nombre_ramo,
    pr.nombre_prod,
    ase.nombre_aseg,
    i.nombre_interm,
    fp.nombre_forma_pago,
    fe.nombre_formaexp,
    u.nombre_usuario,
    u.apodo_usuario,
    c.tel_cliente,
    c.tipodoc_cliente,
    ep.nombre_estado,
    p.estado_por_pagos,
    p.origen
   FROM ((((((((((polizas p
     LEFT JOIN clientes c ON ((c.id = p.cliente_id)))
     LEFT JOIN asesores a ON ((a.id = p.asesor_id)))
     LEFT JOIN ramos r ON ((r.id = p.ramo_id)))
     LEFT JOIN productos pr ON ((pr.id = p.producto_id)))
     LEFT JOIN aseguradoras ase ON ((ase.id = p.aseg_id)))
     LEFT JOIN intermediarios i ON ((i.id = p.intermediario_id)))
     LEFT JOIN formas_pago fp ON ((fp.id = p.forma_pago_id)))
     LEFT JOIN formaexp fe ON ((fe.id = p.formaexp_id)))
     LEFT JOIN usuarios u ON ((u.id = p.usuario_id)))
     LEFT JOIN estados_poliza ep ON ((ep.id = p.estado_poliza_id)))
$v$;
end $$;

-- Comprobación: la vista debe seguir devolviendo las mismas filas y ahora tiene la columna origen.
select (select count(*) from vw_polizas_busqueda) as filas_vista,
       (select count(*) from polizas) as filas_tabla,
       exists (select 1 from information_schema.columns
                where table_name = 'vw_polizas_busqueda' and column_name = 'origen') as tiene_origen,
       (select array_to_string(reloptions, ', ') from pg_class where relname = 'vw_polizas_busqueda') as opciones_vista;
