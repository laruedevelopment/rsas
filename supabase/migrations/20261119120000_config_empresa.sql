-- Datos de la empresa (agencia) que usa esta base: nombre, NIT, contacto y textos de marca.
-- Una sola fila. Sirve para que el mismo código atienda a varias agencias, cada una con su base.
-- Solo agrega una tabla nueva y la siembra con los datos actuales de Rueda Serrano.

create table if not exists config_empresa (
  id smallint primary key default 1 check (id = 1),
  nombre text not null,
  nombre_corto text not null,
  eslogan text not null,
  nit text not null,
  ciudad text not null,
  pais text not null default 'Colombia',
  celular text not null,
  correo text not null,
  sistema text not null default 'SegurApp – Sistema de Gestión de Pólizas',
  actualizado timestamptz not null default now()
);

insert into config_empresa (id, nombre, nombre_corto, eslogan, nit, ciudad, pais, celular, correo)
values (1, 'Rueda Serrano Asesores de Seguros', 'Rueda Serrano Asesores', 'Asesoría y gestión de seguros',
        '63.362.817-2', 'Bucaramanga', 'Colombia', '3153729644', 'lstellaserranom@yahoo.com')
on conflict (id) do nothing;

alter table config_empresa enable row level security;
revoke all on config_empresa from anon;
grant select on config_empresa to authenticated;

drop policy if exists config_empresa_lectura on config_empresa;
create policy config_empresa_lectura on config_empresa for select to authenticated
  using ((select app_rol()) is not null);

-- Solo el Administrador la cambia, y siempre por esta función (valida y no permite dejar campos vacíos).
create or replace function config_empresa_guardar(
  p_nombre text, p_nombre_corto text, p_eslogan text, p_nit text, p_ciudad text, p_pais text,
  p_celular text, p_correo text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(app_rol(), '') <> 'A' then
    raise exception 'Solo el administrador puede cambiar los datos de la empresa.' using errcode = 'P0001';
  end if;
  if least(length(btrim(coalesce(p_nombre, ''))), length(btrim(coalesce(p_nombre_corto, ''))), length(btrim(coalesce(p_nit, ''))),
           length(btrim(coalesce(p_ciudad, ''))), length(btrim(coalesce(p_celular, ''))), length(btrim(coalesce(p_correo, '')))) = 0 then
    raise exception 'Nombre, nombre corto, NIT, ciudad, celular y correo son obligatorios.' using errcode = 'P0001';
  end if;
  update config_empresa set
    nombre = btrim(p_nombre), nombre_corto = btrim(p_nombre_corto),
    eslogan = coalesce(nullif(btrim(coalesce(p_eslogan, '')), ''), eslogan),
    nit = btrim(p_nit), ciudad = btrim(p_ciudad),
    pais = coalesce(nullif(btrim(coalesce(p_pais, '')), ''), pais),
    celular = btrim(p_celular), correo = btrim(p_correo), actualizado = now()
  where id = 1;
end;
$$;

revoke all on function config_empresa_guardar(text, text, text, text, text, text, text, text) from public, anon;
grant execute on function config_empresa_guardar(text, text, text, text, text, text, text, text) to authenticated;
