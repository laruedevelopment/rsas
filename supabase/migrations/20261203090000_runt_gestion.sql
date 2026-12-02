-- Qué se hace con los vehículos que el RUNT no encuentra (o que ya no interesan para SOAT):
-- descartarlos con un motivo, o recordar el documento del propietario con el que sí responde.
-- Solo AGREGA una tabla. Se puede correr más de una vez.

create table if not exists runt_gestion (
  placa text not null check (placa ~ '^[A-Z0-9]{5,7}$'),
  cliente_id bigint not null,      -- si otro cliente asegura después la misma placa, empieza de cero
  descartado boolean not null default false,
  motivo text check (motivo in ('VENDIDO', 'OTRO_SOAT', 'NO_ASEGURADO', 'OTRO')),
  nota text check (char_length(nota) <= 300),
  tipo_documento text,             -- documento del propietario (cuando no es el cliente de la póliza)
  documento text,
  usuario_id bigint,
  fecha timestamptz not null default now(),
  primary key (placa, cliente_id)
);

alter table runt_gestion enable row level security;
revoke all on runt_gestion from anon, authenticated;
grant select, insert, update on runt_gestion to authenticated;
grant all on runt_gestion to service_role;

drop policy if exists runt_gestion_lectura on runt_gestion;
create policy runt_gestion_lectura on runt_gestion for select to authenticated
  using ((select app_rol()) is not null);
drop policy if exists runt_gestion_crear on runt_gestion;
create policy runt_gestion_crear on runt_gestion for insert to authenticated
  with check ((select app_rol()) = 'A');
drop policy if exists runt_gestion_cambiar on runt_gestion;
create policy runt_gestion_cambiar on runt_gestion for update to authenticated
  using ((select app_rol()) = 'A') with check ((select app_rol()) = 'A');
