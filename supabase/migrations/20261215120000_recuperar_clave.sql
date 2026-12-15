-- "¿Olvidó su contraseña?": la persona escribe su usuario y el correo registrado en el sistema; si
-- coinciden, elige una contraseña nueva. Sin administrador y sin envío de correos (más adelante, si
-- la empresa crece, se puede pedir un código por correo).
-- Solo agrega una función; no cambia datos. Se puede ejecutar más de una vez.
--
-- La función solo la puede llamar la Edge Function `login` (service_role), nunca el navegador directo.
-- Los intentos con datos que no coinciden cuentan para el mismo bloqueo del ingreso (5 en 15 minutos).
-- Devuelve 'ok', 'datos' (usuario y correo no coinciden, o el usuario no tiene correo),
-- 'bloqueado' o 'corta' (menos de 8 o más de 128 caracteres).
create or replace function recuperar_clave(p_apodo text, p_correo text, p_nueva text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_apodo text := left(coalesce(p_apodo, ''), 64);
  v_correo text := lower(btrim(left(coalesce(p_correo, ''), 200)));
  v_fallos int;
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended(lower(v_apodo), 0));

  select count(*) into v_fallos from login_intentos
   where lower(apodo) = lower(v_apodo) and not exitoso and fecha > now() - interval '15 minutes';
  if v_fallos >= 5 then
    return 'bloqueado';
  end if;

  select id into v_id from usuarios
   where lower(apodo_usuario) = lower(v_apodo)
     and estado_usuario
     and v_correo <> ''
     and lower(btrim(coalesce(correo_usuario, ''))) = v_correo
   limit 1;
  if v_id is null then
    insert into login_intentos (apodo, exitoso) values (v_apodo, false);
    delete from login_intentos where fecha < now() - interval '30 days';
    return 'datos';
  end if;

  if char_length(coalesce(p_nueva, '')) < 8 or char_length(p_nueva) > 128 then
    return 'corta';
  end if;

  update usuarios set clave_usuario = crypt(p_nueva, gen_salt('bf', 11)), clave_temporal = false where id = v_id;
  delete from login_intentos where lower(apodo) = lower(v_apodo) and not exitoso;
  return 'ok';
end;
$$;
revoke all on function recuperar_clave(text, text, text) from public, anon, authenticated;
grant execute on function recuperar_clave(text, text, text) to service_role;
