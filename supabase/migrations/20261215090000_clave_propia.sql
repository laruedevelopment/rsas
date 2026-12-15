-- Cada persona cambia su propia contraseña; el administrador solo puede dar una TEMPORAL que se
-- muestra una vez y que la persona debe cambiar al entrar (el administrador nunca conoce la definitiva).
-- Solo agrega una columna y funciones; no cambia datos. Se puede ejecutar más de una vez.

alter table usuarios add column if not exists clave_temporal boolean not null default false;
-- Las columnas de usuarios se leen una a una (nunca el hash de la clave).
grant select (clave_temporal) on usuarios to authenticated;

-- ── El login informa si la clave es temporal ────────────────────────────────
-- Igual a la versión de 20261014090000, más el campo clave_temporal.
create or replace function autenticar_usuario_v2(p_apodo text, p_clave text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_apodo text := left(coalesce(p_apodo, ''), 64);
  v_fallos int;
  v_u usuarios%rowtype;
  v_ok boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(lower(v_apodo), 0));

  select count(*) into v_fallos
    from login_intentos
   where lower(apodo) = lower(v_apodo)
     and not exitoso
     and fecha > now() - interval '15 minutes';
  if v_fallos >= 5 then
    return jsonb_build_object('ok', false, 'bloqueado', true);
  end if;

  select * into v_u
    from usuarios u
   where u.apodo_usuario = p_apodo
     and u.estado_usuario = true
     and u.clave_usuario = crypt(p_clave, u.clave_usuario)
   limit 1;
  v_ok := found;

  insert into login_intentos (apodo, exitoso) values (v_apodo, v_ok);
  delete from login_intentos where fecha < now() - interval '30 days';
  if not v_ok then
    return jsonb_build_object('ok', false);
  end if;

  delete from login_intentos where lower(apodo) = lower(v_apodo) and not exitoso;

  if v_u.clave_usuario !~ '^\$2[aby]\$(1[1-9]|[2-3][0-9])\$' then
    update usuarios set clave_usuario = crypt(p_clave, gen_salt('bf', 11)) where id = v_u.id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'usuario', jsonb_build_object(
      'id', v_u.id,
      'apodo_usuario', v_u.apodo_usuario,
      'nombre_usuario', v_u.nombre_usuario,
      'rol', v_u.rol,
      'asesor_id', v_u.asesor_id,
      'correo_usuario', v_u.correo_usuario,
      'estado_usuario', v_u.estado_usuario,
      'clave_temporal', v_u.clave_temporal
    )
  );
end;
$$;

revoke all on function autenticar_usuario_v2(text, text) from public, anon, authenticated;
grant execute on function autenticar_usuario_v2(text, text) to service_role;

-- ── Cambiar la propia contraseña ────────────────────────────────────────────
-- Devuelve 'ok', 'incorrecta' (la actual no coincide), 'bloqueado' (demasiados intentos),
-- 'corta' (menos de 8 o más de 128 caracteres) o 'igual' (la nueva es la misma).
-- Los intentos fallidos cuentan para el mismo bloqueo del login.
create or replace function cambiar_mi_clave(p_actual text, p_nueva text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_id bigint := app_usuario_id();
  v_apodo text;
  v_hash text;
  v_fallos int;
begin
  if v_id is null then
    return 'incorrecta';
  end if;
  select apodo_usuario, clave_usuario into v_apodo, v_hash from usuarios where id = v_id and estado_usuario;
  if not found then
    return 'incorrecta';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(lower(v_apodo), 0));
  select count(*) into v_fallos from login_intentos
   where lower(apodo) = lower(v_apodo) and not exitoso and fecha > now() - interval '15 minutes';
  if v_fallos >= 5 then
    return 'bloqueado';
  end if;

  if v_hash <> crypt(coalesce(p_actual, ''), v_hash) then
    insert into login_intentos (apodo, exitoso) values (left(v_apodo, 64), false);
    return 'incorrecta';
  end if;
  if char_length(coalesce(p_nueva, '')) < 8 or char_length(p_nueva) > 128 then
    return 'corta';
  end if;
  if p_nueva = p_actual then
    return 'igual';
  end if;

  update usuarios set clave_usuario = crypt(p_nueva, gen_salt('bf', 11)), clave_temporal = false where id = v_id;
  delete from login_intentos where lower(apodo) = lower(v_apodo) and not exitoso;
  return 'ok';
end;
$$;
revoke all on function cambiar_mi_clave(text, text) from public, anon;
grant execute on function cambiar_mi_clave(text, text) to authenticated;

-- ── Contraseña temporal (solo Administrador) ────────────────────────────────
-- Genera una al azar, la deja como clave de ese usuario (que deberá cambiarla al entrar), le quita
-- el bloqueo por intentos y la devuelve UNA vez. No se puede usar sobre uno mismo.
create or replace function asignar_clave_temporal(p_usuario_id bigint) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_alfabeto constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  v_clave text := '';
  v_apodo text;
  i int;
begin
  if upper(coalesce(app_rol(), '')) <> 'A' then
    raise exception 'Solo un administrador puede asignar una contraseña temporal.' using errcode = '42501';
  end if;
  if p_usuario_id = app_usuario_id() then
    raise exception 'Para su propia contraseña use «Cambiar mi contraseña».';
  end if;
  select apodo_usuario into v_apodo from usuarios where id = p_usuario_id;
  if not found then
    raise exception 'El usuario no existe.';
  end if;
  for i in 1..10 loop
    v_clave := v_clave || substr(v_alfabeto, 1 + (get_byte(gen_random_bytes(1), 0) % length(v_alfabeto)), 1);
  end loop;
  update usuarios set clave_usuario = crypt(v_clave, gen_salt('bf', 11)), clave_temporal = true where id = p_usuario_id;
  delete from login_intentos where lower(apodo) = lower(v_apodo) and not exitoso;
  return v_clave;
end;
$$;
revoke all on function asignar_clave_temporal(bigint) from public, anon;
grant execute on function asignar_clave_temporal(bigint) to authenticated;
