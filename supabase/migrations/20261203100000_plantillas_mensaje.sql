-- Textos de los mensajes para clientes, editables desde la aplicación. Si no hay fila, la
-- aplicación usa su texto original. Solo AGREGA una tabla. Se puede correr más de una vez.

create table if not exists plantillas_mensaje (
  clave text primary key check (clave in ('soat_por_vencer', 'soat_vencido', 'soat_sin_fecha', 'seguro_por_vencer', 'seguro_vencido')),
  texto text not null check (char_length(btrim(texto)) between 1 and 2000),
  usuario_id bigint,
  factualizado timestamptz not null default now()
);

alter table plantillas_mensaje enable row level security;
revoke all on plantillas_mensaje from anon, authenticated;
grant select, insert, update, delete on plantillas_mensaje to authenticated;
grant all on plantillas_mensaje to service_role;

drop policy if exists plantillas_mensaje_lectura on plantillas_mensaje;
create policy plantillas_mensaje_lectura on plantillas_mensaje for select to authenticated
  using ((select app_rol()) is not null);
drop policy if exists plantillas_mensaje_crear on plantillas_mensaje;
create policy plantillas_mensaje_crear on plantillas_mensaje for insert to authenticated
  with check ((select app_rol()) = 'A');
drop policy if exists plantillas_mensaje_cambiar on plantillas_mensaje;
create policy plantillas_mensaje_cambiar on plantillas_mensaje for update to authenticated
  using ((select app_rol()) = 'A') with check ((select app_rol()) = 'A');
drop policy if exists plantillas_mensaje_restaurar on plantillas_mensaje;
create policy plantillas_mensaje_restaurar on plantillas_mensaje for delete to authenticated
  using ((select app_rol()) = 'A');
