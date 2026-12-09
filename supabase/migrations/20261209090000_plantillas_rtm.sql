-- Permite guardar los textos de la revisión técnico-mecánica en plantillas_mensaje. Solo amplía las
-- claves aceptadas: no cambia ni borra datos. Se puede correr más de una vez.

alter table plantillas_mensaje drop constraint if exists plantillas_mensaje_clave_check;
alter table plantillas_mensaje add constraint plantillas_mensaje_clave_check
  check (clave in ('soat_por_vencer', 'soat_vencido', 'soat_sin_fecha', 'seguro_por_vencer', 'seguro_vencido', 'rtm_por_vencer', 'rtm_vencido'));
