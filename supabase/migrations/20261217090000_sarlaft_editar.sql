-- Editar un SARLAFT ya guardado: corregir lo que la IA leyó mal o completar a mano.
-- Cada edición guarda una copia de lo anterior en sarlaft_ediciones (quién y cuándo), así que nada se pierde.
-- Solo AGREGA columnas, una tabla y una función; no cambia datos. Requiere 20261210090000 y 20261214090000.
-- Se puede ejecutar más de una vez.

begin;

alter table sarlaft
  add column if not exists editado_por bigint,
  add column if not exists editado_en timestamptz;

create table if not exists sarlaft_ediciones (
  id bigint generated always as identity primary key,
  sarlaft_id bigint not null references sarlaft(id),
  usuario_id bigint,
  fecha timestamptz not null default now(),
  antes jsonb not null
);
create index if not exists sarlaft_ediciones_sarlaft on sarlaft_ediciones (sarlaft_id, fecha desc);

-- La copia de lo anterior trae datos personales: solo la ve el Administrador y solo se escribe por la función.
alter table sarlaft_ediciones enable row level security;
revoke all on sarlaft_ediciones from anon, authenticated;
grant select on sarlaft_ediciones to authenticated;
grant all on sarlaft_ediciones to service_role;
drop policy if exists sarlaft_ediciones_leer on sarlaft_ediciones;
create policy sarlaft_ediciones_leer on sarlaft_ediciones for select to authenticated
  using ((select app_rol()) = 'A');

-- Cambia los datos de un formulario no anulado. El documento se recalcula de lo escrito (si se corrige el
-- número, el formulario pasa a la persona correcta). Misma regla de fechas y de tamaño que al crear.
create or replace function sarlaft_editar(
  p_id bigint, p_nombre text, p_tipo_documento text, p_fecha date, p_aseguradora text, p_datos jsonb
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actual sarlaft%rowtype;
  v_nombre text := btrim(coalesce(p_nombre, ''));
  v_aseg text := nullif(btrim(coalesce(p_aseguradora, '')), '');
  v_doc text;
begin
  if nivel_modulo('sarlaft') <> 'E' then
    raise exception 'No tiene permiso para editar formularios SARLAFT.' using errcode = '42501';
  end if;
  select * into v_actual from sarlaft where id = p_id and not anulado for update;
  if not found then
    raise exception 'El formulario no existe o está anulado.';
  end if;
  if char_length(v_nombre) < 2 or char_length(v_nombre) > 200 then
    raise exception 'Escriba el nombre de la persona.';
  end if;
  if p_fecha is null then
    raise exception 'Escriba la fecha del formulario.';
  end if;
  if v_aseg is not null and char_length(v_aseg) > 120 then
    raise exception 'La aseguradora es demasiado larga.';
  end if;
  if p_datos is null or jsonb_typeof(p_datos) <> 'object' or pg_column_size(p_datos) > 20000 then
    raise exception 'Los datos del formulario no son válidos.';
  end if;
  v_doc := upper(regexp_replace(coalesce(p_datos ->> 'numero_documento', ''), '[^0-9A-Za-z]', '', 'g'));
  if v_doc !~ '^[0-9A-Z]{3,20}$' then
    raise exception 'El número de documento no es válido.';
  end if;

  insert into sarlaft_ediciones (sarlaft_id, usuario_id, antes) values (p_id, app_usuario_id(), to_jsonb(v_actual));
  update sarlaft
     set doc_norm = v_doc,
         tipo_documento = nullif(btrim(coalesce(p_tipo_documento, '')), ''),
         nombre = v_nombre,
         fecha_diligenciamiento = p_fecha,
         aseguradora = v_aseg,
         datos = p_datos,
         editado_por = app_usuario_id(),
         editado_en = now()
   where id = p_id;
end $$;
revoke all on function sarlaft_editar(bigint, text, text, date, text, jsonb) from public, anon;
grant execute on function sarlaft_editar(bigint, text, text, date, text, jsonb) to authenticated;

commit;
