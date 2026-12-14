-- Endurece SARLAFT y los permisos antes de producción (revisión de seguridad del 2026-12-14).
-- No borra ni cambia datos. Requiere 20261210090000. Se puede ejecutar más de una vez.

begin;

-- ── Quién anuló y cuándo ────────────────────────────────────────────────────
alter table sarlaft
  add column if not exists anulado_por bigint,
  add column if not exists anulado_en timestamptz;

-- ── Columnas que la aplicación puede escribir ───────────────────────────────
-- Al crear no se envían id, fcreado ni los datos de anulación: los pone la base. Anular ya no es
-- una actualización directa: se hace con sarlaft_anular().
revoke insert, update on sarlaft from authenticated;
grant insert (doc_norm, tipo_documento, nombre, fecha_diligenciamiento, aseguradora, datos, enlace, usuario_id)
  on sarlaft to authenticated;
grant update (enlace) on sarlaft to authenticated;

-- ── Topes restrictivos ──────────────────────────────────────────────────────
-- Las políticas restrictivas se cumplen SIEMPRE, aunque un script viejo vuelva a crear una política
-- de acceso total sobre todas las tablas. Los anulados solo los ve el Administrador.
drop policy if exists sarlaft_tope_lectura on sarlaft;
create policy sarlaft_tope_lectura on sarlaft as restrictive for select to authenticated
  using ((select nivel_modulo('sarlaft')) in ('V', 'E') and (not anulado or (select app_rol()) = 'A'));
drop policy if exists sarlaft_tope_crear on sarlaft;
create policy sarlaft_tope_crear on sarlaft as restrictive for insert to authenticated
  with check ((select nivel_modulo('sarlaft')) = 'E' and usuario_id = (select app_usuario_id()) and not anulado);
drop policy if exists sarlaft_tope_cambiar on sarlaft;
create policy sarlaft_tope_cambiar on sarlaft as restrictive for update to authenticated
  using ((select nivel_modulo('sarlaft')) = 'E') with check ((select nivel_modulo('sarlaft')) = 'E');

drop policy if exists permisos_tope_lectura on permisos_modulo;
create policy permisos_tope_lectura on permisos_modulo as restrictive for select to authenticated
  using ((select app_rol()) is not null);
drop policy if exists permisos_tope_crear on permisos_modulo;
create policy permisos_tope_crear on permisos_modulo as restrictive for insert to authenticated
  with check ((select app_rol()) = 'A');
drop policy if exists permisos_tope_cambiar on permisos_modulo;
create policy permisos_tope_cambiar on permisos_modulo as restrictive for update to authenticated
  using ((select app_rol()) = 'A') with check ((select app_rol()) = 'A');

-- ── La fecha del formulario no puede ser futura ─────────────────────────────
create or replace function sarlaft_validar_fecha() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.fecha_diligenciamiento > (now() at time zone 'America/Bogota')::date then
    raise exception 'La fecha del formulario no puede ser futura.';
  end if;
  return new;
end $$;
drop trigger if exists sarlaft_fecha on sarlaft;
create trigger sarlaft_fecha before insert or update of fecha_diligenciamiento on sarlaft
  for each row execute function sarlaft_validar_fecha();

-- ── Anular ──────────────────────────────────────────────────────────────────
-- Solo en un sentido (no se puede reactivar desde la aplicación) y de a un formulario.
create or replace function sarlaft_anular(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if nivel_modulo('sarlaft') <> 'E' then
    raise exception 'No tiene permiso para anular formularios SARLAFT.' using errcode = '42501';
  end if;
  update sarlaft set anulado = true, anulado_por = app_usuario_id(), anulado_en = now()
    where id = p_id and not anulado;
  if not found then
    raise exception 'El formulario no existe o ya estaba anulado.';
  end if;
end $$;
revoke all on function sarlaft_anular(bigint) from public, anon;
grant execute on function sarlaft_anular(bigint) to authenticated;

-- ── Quién cambió un permiso lo pone la base, no el navegador ────────────────
create or replace function permisos_modulo_sello() returns trigger
language plpgsql set search_path = public as $$
begin
  new.usuario_id := coalesce(app_usuario_id(), new.usuario_id);
  new.factualizado := now();
  return new;
end $$;
drop trigger if exists permisos_modulo_sello on permisos_modulo;
create trigger permisos_modulo_sello before insert or update on permisos_modulo
  for each row execute function permisos_modulo_sello();

commit;
