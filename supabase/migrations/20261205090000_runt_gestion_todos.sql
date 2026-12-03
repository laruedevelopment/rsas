-- Descartar (y restaurar) vehículos deja de ser solo del Administrador: lo puede hacer cualquier
-- usuario activo de la aplicación, y queda a su nombre. El documento de otro propietario sigue
-- escribiéndolo únicamente el servidor. Se puede correr más de una vez.

revoke insert, update on runt_gestion from authenticated;
grant insert (placa, cliente_id, descartado, motivo, nota, usuario_id, fecha) on runt_gestion to authenticated;
grant update (placa, cliente_id, descartado, motivo, nota, usuario_id, fecha) on runt_gestion to authenticated;

drop policy if exists runt_gestion_crear on runt_gestion;
create policy runt_gestion_crear on runt_gestion for insert to authenticated
  with check ((select app_rol()) is not null and usuario_id = (select app_usuario_id()));
drop policy if exists runt_gestion_cambiar on runt_gestion;
create policy runt_gestion_cambiar on runt_gestion for update to authenticated
  using ((select app_rol()) is not null)
  with check ((select app_rol()) is not null and usuario_id = (select app_usuario_id()));
