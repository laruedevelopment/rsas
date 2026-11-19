-- Origen de cada póliza (manual, con IA desde el formulario, o carga masiva) y vínculo con el
-- consumo de IA que la generó. Solo agrega columnas nuevas (nulas) y una función; no cambia datos.
-- Las pólizas anteriores quedan con origen NULL ("sin dato").

-- Comprueba antes de crear nada que la tabla tiene las columnas que usa la función de abajo.
do $$
begin
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'polizas' and column_name in ('id', 'usuario_id', 'fcreado')) < 3 then
    raise exception 'La tabla polizas no tiene id, usuario_id y fcreado: avise antes de continuar.';
  end if;
end $$;

alter table polizas add column if not exists origen text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'polizas_origen_chk') then
    alter table polizas add constraint polizas_origen_chk check (origen is null or origen in ('manual', 'ia', 'masiva')) not valid;
  end if;
end $$;

alter table consumo_ia add column if not exists poliza_id bigint;
create index if not exists consumo_ia_poliza_idx on consumo_ia (poliza_id) where poliza_id is not null;

-- La app la llama justo después de crear la póliza. Solo marca pólizas propias (o cualquiera si es
-- Administrador), recién creadas (10 minutos) y sin origen todavía: no sirve para cambiar las antiguas.
-- Si el origen es "ia", enlaza las llamadas a Gemini del mismo usuario hechas en esa ventana corta.
create or replace function poliza_marcar_origen(
  p_poliza_id bigint, p_origen text, p_ia_desde timestamptz default null, p_ia_hasta timestamptz default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pol record;
  v_uid bigint := app_usuario_id();
begin
  if app_rol() is null then
    raise exception 'No tiene permiso.' using errcode = 'P0001';
  end if;
  if p_origen is null or p_origen not in ('manual', 'ia', 'masiva') then
    raise exception 'Origen no válido.' using errcode = 'P0001';
  end if;
  select id, usuario_id, fcreado, origen into v_pol from polizas where id = p_poliza_id;
  if not found then
    raise exception 'La póliza no existe.' using errcode = 'P0001';
  end if;
  if v_pol.origen is not null then
    return;  -- ya tiene origen: no se cambia
  end if;
  if app_rol() <> 'A' and (v_pol.usuario_id is distinct from v_uid) then
    raise exception 'Solo puede marcar sus propias pólizas.' using errcode = 'P0001';
  end if;
  if v_pol.fcreado is null or v_pol.fcreado < now() - interval '10 minutes' then
    raise exception 'La póliza ya no es reciente.' using errcode = 'P0001';
  end if;

  update polizas set origen = p_origen where id = p_poliza_id;

  if p_origen = 'ia' and p_ia_desde is not null and p_ia_hasta is not null
     and p_ia_hasta >= p_ia_desde and p_ia_hasta - p_ia_desde <= interval '15 minutes' then
    update consumo_ia set poliza_id = p_poliza_id
     where usuario_id = v_uid and funcion = 'extraer-poliza' and poliza_id is null
       and creado between p_ia_desde - interval '5 seconds' and p_ia_hasta + interval '5 seconds';
  end if;
end;
$$;

revoke all on function poliza_marcar_origen(bigint, text, timestamptz, timestamptz) from public, anon;
grant execute on function poliza_marcar_origen(bigint, text, timestamptz, timestamptz) to authenticated;
