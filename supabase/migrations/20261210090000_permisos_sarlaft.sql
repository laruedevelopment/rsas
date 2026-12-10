-- Permisos por módulo y rol (los define el administrador de cada empresa) y registro de los
-- formularios SARLAFT (conocimiento del cliente). Solo AGREGA tablas y funciones; no cambia
-- nada de lo que ya existe. Se puede ejecutar más de una vez.

-- ── Permisos ────────────────────────────────────────────────────────────────
-- El Administrador (rol A) siempre puede todo. Para los demás roles: sin fila = sin acceso.
-- Nivel: N sin acceso, V solo ver, E ver y registrar.

create table if not exists permisos_modulo (
  modulo text not null check (modulo ~ '^[a-z_]{2,30}$'),
  rol text not null check (rol in ('S', 'D')),
  nivel text not null check (nivel in ('N', 'V', 'E')),
  usuario_id bigint,
  factualizado timestamptz not null default now(),
  primary key (modulo, rol)
);

alter table permisos_modulo enable row level security;
revoke all on permisos_modulo from anon, authenticated;
grant select, insert, update on permisos_modulo to authenticated;
grant all on permisos_modulo to service_role;

-- Por si una migración general dejó la política de acceso total, que anularía estas.
drop policy if exists app_authenticated_full_access on permisos_modulo;
drop policy if exists permisos_modulo_lectura on permisos_modulo;
create policy permisos_modulo_lectura on permisos_modulo for select to authenticated
  using ((select app_rol()) is not null);
drop policy if exists permisos_modulo_crear on permisos_modulo;
create policy permisos_modulo_crear on permisos_modulo for insert to authenticated
  with check ((select app_rol()) = 'A');
drop policy if exists permisos_modulo_cambiar on permisos_modulo;
create policy permisos_modulo_cambiar on permisos_modulo for update to authenticated
  using ((select app_rol()) = 'A') with check ((select app_rol()) = 'A');

-- Nivel del usuario de la sesión en un módulo.
create or replace function nivel_modulo(p_modulo text) returns text
language sql stable security definer set search_path = public as $$
  select case
    when app_rol() is null then 'N'
    when upper(app_rol()) = 'A' then 'E'
    else coalesce((select nivel from permisos_modulo where modulo = p_modulo and rol = upper(app_rol())), 'N')
  end;
$$;
revoke all on function nivel_modulo(text) from public, anon;
grant execute on function nivel_modulo(text) to authenticated;

-- ── SARLAFT ─────────────────────────────────────────────────────────────────
-- Va por el documento de la persona (no por el id del cliente): así sobrevive a la unificación de
-- clientes duplicados y se puede registrar aunque el cliente todavía no exista.
-- El PDF no se guarda: solo los datos y, si se quiere, el enlace a donde está.

create table if not exists sarlaft (
  id bigint generated always as identity primary key,
  doc_norm text not null check (doc_norm ~ '^[0-9A-Z]{3,20}$'),
  tipo_documento text,
  nombre text not null check (char_length(btrim(nombre)) between 2 and 200),
  fecha_diligenciamiento date not null,
  aseguradora text check (char_length(aseguradora) <= 120),
  datos jsonb not null default '{}'::jsonb check (jsonb_typeof(datos) = 'object' and pg_column_size(datos) <= 20000),
  enlace text check (enlace ~* '^https://' and char_length(enlace) <= 1000),
  anulado boolean not null default false,
  usuario_id bigint not null,
  fcreado timestamptz not null default now()
);
create index if not exists sarlaft_doc on sarlaft (doc_norm, fecha_diligenciamiento desc);

alter table sarlaft enable row level security;
revoke all on sarlaft from anon, authenticated;
grant select, insert on sarlaft to authenticated;
-- Lo registrado no se edita ni se borra: se anula y se carga de nuevo. Solo se corrige el enlace.
grant update (anulado, enlace) on sarlaft to authenticated;
grant all on sarlaft to service_role;

drop policy if exists app_authenticated_full_access on sarlaft;
drop policy if exists sarlaft_lectura on sarlaft;
create policy sarlaft_lectura on sarlaft for select to authenticated
  using ((select nivel_modulo('sarlaft')) in ('V', 'E'));
drop policy if exists sarlaft_crear on sarlaft;
create policy sarlaft_crear on sarlaft for insert to authenticated
  with check ((select nivel_modulo('sarlaft')) = 'E' and usuario_id = (select app_usuario_id()) and not anulado);
drop policy if exists sarlaft_cambiar on sarlaft;
create policy sarlaft_cambiar on sarlaft for update to authenticated
  using ((select nivel_modulo('sarlaft')) = 'E') with check ((select nivel_modulo('sarlaft')) = 'E');
