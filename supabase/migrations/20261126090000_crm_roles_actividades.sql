-- CRM: roles y permisos parametrizables + actividades sobre clientes.
-- Solo AGREGA tablas y funciones. No cambia usuarios, clientes, polizas, app_rol() ni políticas existentes:
-- los perfiles del CRM viven en tablas aparte (usuario_perfiles), así nadie pierde acceso a lo de hoy.
-- Se puede ejecutar más de una vez (la semilla no pisa permisos ya ajustados).

create table if not exists roles (
  codigo text primary key check (codigo ~ '^[A-Z_]{2,20}$'),
  nombre text not null,
  nivel int not null default 10,
  activo boolean not null default true,
  fcreado timestamptz not null default now()
);

create table if not exists rol_permisos (
  rol text not null references roles(codigo) on delete cascade,
  permiso text not null,
  primary key (rol, permiso)
);

create table if not exists usuario_perfiles (
  usuario_id bigint primary key references usuarios(id) on delete cascade,
  rol text not null references roles(codigo),
  jefe_id bigint references usuarios(id) on delete set null,
  check (jefe_id is null or jefe_id <> usuario_id)
);

create table if not exists crm_bitacora (
  id bigint generated always as identity primary key,
  usuario_id bigint,
  accion text not null,
  detalle jsonb,
  fcreado timestamptz not null default now()
);

create table if not exists cliente_actividades (
  id bigint generated always as identity primary key,
  cliente_id bigint not null references clientes(id) on delete cascade,
  poliza_id bigint references polizas(id) on delete set null,
  tipo text not null check (tipo in ('N', 'L', 'W', 'C', 'V', 'T')),  -- nota, llamada, WhatsApp, correo, visita, tarea
  asunto text not null check (length(asunto) between 1 and 120),
  detalle text check (length(detalle) <= 1000),
  estado text not null check (estado in ('H', 'P', 'X')),             -- hecha, pendiente, anulada
  vence date,
  asignado_a bigint references usuarios(id) on delete set null,
  creado_por bigint,
  fcreado timestamptz not null default now(),
  cerrado_por bigint,
  fcerrado timestamptz
);
create index if not exists cliente_actividades_cliente on cliente_actividades (cliente_id, fcreado desc);
create index if not exists cliente_actividades_pendientes on cliente_actividades (asignado_a, estado, vence);

-- Semilla de roles. Los tres primeros corresponden a los roles de hoy (A, S, D) y ven todos los
-- clientes como hoy; GERENTE, COORDINADOR y ASESOR son nuevos y se asignan a quien se quiera.
insert into roles (codigo, nombre, nivel) values
  ('ADMIN', 'Administrador', 100),
  ('GERENTE', 'Gerente', 80),
  ('COORDINADOR', 'Coordinador', 50),
  ('SUPERVISOR', 'Supervisor (comisiones)', 30),
  ('DIGITADOR', 'Digitador', 20),
  ('ASESOR', 'Asesor', 10)
on conflict (codigo) do nothing;

-- Solo se siembran los permisos de un rol que todavía no tiene ninguno.
insert into rol_permisos (rol, permiso)
select s.rol, s.permiso
from (values
  ('ADMIN', 'clientes.ver_todos'), ('ADMIN', 'actividades.asignar'), ('ADMIN', 'actividades.anular_ajenas'), ('ADMIN', 'notas.ver'),
  ('ADMIN', 'usuarios.administrar'), ('ADMIN', 'roles.administrar'),
  ('GERENTE', 'clientes.ver_todos'), ('GERENTE', 'actividades.asignar'), ('GERENTE', 'actividades.anular_ajenas'), ('GERENTE', 'notas.ver'),
  ('COORDINADOR', 'clientes.ver_equipo'), ('COORDINADOR', 'actividades.asignar'), ('COORDINADOR', 'notas.ver'),
  ('SUPERVISOR', 'clientes.ver_todos'), ('SUPERVISOR', 'notas.ver'),
  ('DIGITADOR', 'clientes.ver_todos'), ('DIGITADOR', 'notas.ver'),
  ('ASESOR', 'notas.ver')
) as s(rol, permiso)
where not exists (select 1 from rol_permisos r where r.rol = s.rol)
on conflict do nothing;

-- ── Funciones de permisos ────────────────────────────────────────────────────

-- Perfil del usuario de la sesión: el asignado o, si no tiene, el equivalente a su rol de hoy.
create or replace function app_perfil() returns text
language sql stable security definer set search_path = public as $$
  select case when app_rol() is null then null else coalesce(
    (select p.rol from usuario_perfiles p join roles r on r.codigo = p.rol and r.activo where p.usuario_id = app_usuario_id()),
    case upper(app_rol()) when 'A' then 'ADMIN' when 'S' then 'SUPERVISOR' else 'DIGITADOR' end
  ) end;
$$;

-- El administrador de hoy (rol A) puede todo, para que nunca quede nadie sin poder configurar.
create or replace function puede(p_permiso text) returns boolean
language sql stable security definer set search_path = public as $$
  select app_rol() is not null and (
    upper(app_rol()) = 'A'
    or exists (select 1 from rol_permisos where rol = app_perfil() and permiso = p_permiso)
  );
$$;

-- Usuarios dentro del alcance: uno mismo y, con "ver_equipo", quienes dependen de él (en cadena).
create or replace function crm_equipo() returns setof bigint
language sql stable security definer set search_path = public as $$
  with recursive equipo(id) as (
    select app_usuario_id()
    union
    select p.usuario_id from usuario_perfiles p join equipo e on p.jefe_id = e.id
    where puede('clientes.ver_equipo')
  )
  select id from equipo;
$$;

-- ¿Puede ver este cliente? Todos, o los del asesor propio (y del equipo).
-- Un cliente sin asesor solo lo ve quien ve todos.
create or replace function cliente_visible(p_cliente_id bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select app_rol() is not null and (
    puede('clientes.ver_todos')
    or exists (
      select 1 from clientes c
      where c.id = p_cliente_id and c.asesor_id in (
        select u.asesor_id from usuarios u where u.id in (select crm_equipo()) and u.asesor_id is not null
      )
    )
  );
$$;

create or replace function crm_mis_permisos() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'perfil', app_perfil(),
    'permisos', coalesce((
      select jsonb_agg(distinct permiso order by permiso) from rol_permisos
      where app_rol() is not null and (rol = app_perfil() or upper(app_rol()) = 'A')
    ), '[]'::jsonb)
  );
$$;

-- ── Actividades: se escriben solo por estas funciones ─────────────────────────

create or replace function actividad_crear(
  p_cliente_id bigint, p_tipo text, p_asunto text, p_detalle text default null,
  p_vence date default null, p_asignado bigint default null, p_poliza_id bigint default null
) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_yo bigint := app_usuario_id();
  v_asunto text := nullif(btrim(coalesce(p_asunto, '')), '');
  v_detalle text := nullif(btrim(coalesce(p_detalle, '')), '');
  v_pendiente boolean := p_tipo = 'T' or p_vence is not null;
  v_asignado bigint := p_asignado;
  v_id bigint;
begin
  if app_rol() is null then
    raise exception 'No tiene permiso para registrar actividades.' using errcode = 'P0001';
  end if;
  if not cliente_visible(p_cliente_id) or not exists (select 1 from clientes where id = p_cliente_id) then
    raise exception 'Ese cliente no existe o no está a su cargo.' using errcode = 'P0001';
  end if;
  if p_tipo is null or p_tipo not in ('N', 'L', 'W', 'C', 'V', 'T') then
    raise exception 'Tipo de actividad no válido.' using errcode = 'P0001';
  end if;
  if v_asunto is null or length(v_asunto) > 120 then
    raise exception 'Escriba un asunto de máximo 120 caracteres.' using errcode = 'P0001';
  end if;
  if v_detalle is not null and length(v_detalle) > 1000 then
    raise exception 'El detalle es muy largo (máximo 1000 caracteres).' using errcode = 'P0001';
  end if;
  if p_poliza_id is not null and not exists (select 1 from polizas where id = p_poliza_id and cliente_id = p_cliente_id) then
    raise exception 'La póliza no es de ese cliente.' using errcode = 'P0001';
  end if;
  if v_asignado is not null and v_asignado <> v_yo then
    if not puede('actividades.asignar') then
      raise exception 'No tiene permiso para asignar actividades a otras personas.' using errcode = 'P0001';
    end if;
    if not exists (select 1 from usuarios where id = v_asignado and estado_usuario) then
      raise exception 'El usuario asignado no está activo.' using errcode = 'P0001';
    end if;
    if not puede('clientes.ver_todos') and v_asignado not in (select crm_equipo()) then
      raise exception 'Solo puede asignar a personas de su equipo.' using errcode = 'P0001';
    end if;
  end if;
  if v_pendiente then v_asignado := coalesce(v_asignado, v_yo); end if;

  insert into cliente_actividades (cliente_id, poliza_id, tipo, asunto, detalle, estado, vence, asignado_a, creado_por, cerrado_por, fcerrado)
  values (p_cliente_id, p_poliza_id, p_tipo, v_asunto, v_detalle,
          case when v_pendiente then 'P' else 'H' end, p_vence, v_asignado, v_yo,
          case when v_pendiente then null else v_yo end, case when v_pendiente then null else now() end)
  returning id into v_id;
  return v_id;
end;
$$;

-- Marcar como hecha ('H') o anular ('X'). Nada se borra.
create or replace function actividad_cambiar_estado(p_id bigint, p_estado text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_yo bigint := app_usuario_id();
  a cliente_actividades%rowtype;
begin
  if app_rol() is null then
    raise exception 'No tiene permiso para cambiar actividades.' using errcode = 'P0001';
  end if;
  if p_estado is null or p_estado not in ('H', 'X') then
    raise exception 'Estado no válido.' using errcode = 'P0001';
  end if;
  select * into a from cliente_actividades where id = p_id for update;
  if not found or not (cliente_visible(a.cliente_id) or a.asignado_a = v_yo) then
    raise exception 'La actividad no existe.' using errcode = 'P0001';
  end if;
  if a.estado = 'X' or (p_estado = 'H' and a.estado <> 'P') then
    raise exception 'Esa actividad ya está cerrada.' using errcode = 'P0001';
  end if;
  if not (
    a.creado_por = v_yo
    or (p_estado = 'H' and a.asignado_a = v_yo)
    or (puede('actividades.anular_ajenas') and cliente_visible(a.cliente_id))
  ) then
    raise exception 'Solo quien la creó o un responsable puede cambiarla.' using errcode = 'P0001';
  end if;
  update cliente_actividades set estado = p_estado, cerrado_por = v_yo, fcerrado = now() where id = p_id;
end;
$$;

-- Asignar el perfil y el jefe de un usuario (queda en la bitácora). p_rol nulo quita el perfil.
create or replace function crm_asignar_perfil(p_usuario_id bigint, p_rol text, p_jefe_id bigint default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not puede('usuarios.administrar') then
    raise exception 'No tiene permiso para administrar perfiles.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from usuarios where id = p_usuario_id) then
    raise exception 'El usuario no existe.' using errcode = 'P0001';
  end if;
  if p_rol is null then
    delete from usuario_perfiles where usuario_id = p_usuario_id;
  else
    if not exists (select 1 from roles where codigo = p_rol and activo) then
      raise exception 'Ese rol no existe.' using errcode = 'P0001';
    end if;
    -- El jefe no puede ser él mismo ni alguien que dependa de él.
    if p_jefe_id is not null and (p_jefe_id = p_usuario_id or exists (
      with recursive arriba(id) as (
        select p_jefe_id
        union
        select p.jefe_id from usuario_perfiles p join arriba a on p.usuario_id = a.id where p.jefe_id is not null
      )
      select 1 from arriba where id = p_usuario_id
    )) then
      raise exception 'Ese jefe formaría un círculo.' using errcode = 'P0001';
    end if;
    insert into usuario_perfiles (usuario_id, rol, jefe_id) values (p_usuario_id, p_rol, p_jefe_id)
    on conflict (usuario_id) do update set rol = excluded.rol, jefe_id = excluded.jefe_id;
  end if;
  insert into crm_bitacora (usuario_id, accion, detalle)
  values (app_usuario_id(), 'perfil', jsonb_build_object('usuario', p_usuario_id, 'rol', p_rol, 'jefe', p_jefe_id));
end;
$$;

-- ── Seguridad ────────────────────────────────────────────────────────────────

alter table roles enable row level security;
alter table rol_permisos enable row level security;
alter table usuario_perfiles enable row level security;
alter table crm_bitacora enable row level security;
alter table cliente_actividades enable row level security;

revoke all on roles, rol_permisos, usuario_perfiles, crm_bitacora, cliente_actividades from anon, authenticated;
grant select on roles, rol_permisos, usuario_perfiles, crm_bitacora, cliente_actividades to authenticated;

drop policy if exists roles_lectura on roles;
create policy roles_lectura on roles for select to authenticated using ((select app_rol()) is not null);
drop policy if exists rol_permisos_lectura on rol_permisos;
create policy rol_permisos_lectura on rol_permisos for select to authenticated using ((select app_rol()) is not null);
drop policy if exists usuario_perfiles_lectura on usuario_perfiles;
create policy usuario_perfiles_lectura on usuario_perfiles for select to authenticated using ((select app_rol()) is not null);
drop policy if exists crm_bitacora_lectura on crm_bitacora;
create policy crm_bitacora_lectura on crm_bitacora for select to authenticated using ((select puede('roles.administrar')));
drop policy if exists cliente_actividades_lectura on cliente_actividades;
create policy cliente_actividades_lectura on cliente_actividades for select to authenticated
  using (asignado_a = (select app_usuario_id()) or cliente_visible(cliente_id));

revoke all on function app_perfil(), puede(text), crm_equipo(), cliente_visible(bigint), crm_mis_permisos(),
  actividad_crear(bigint, text, text, text, date, bigint, bigint), actividad_cambiar_estado(bigint, text),
  crm_asignar_perfil(bigint, text, bigint) from public, anon;
grant execute on function app_perfil(), puede(text), crm_equipo(), cliente_visible(bigint), crm_mis_permisos(),
  actividad_crear(bigint, text, text, text, date, bigint, bigint), actividad_cambiar_estado(bigint, text),
  crm_asignar_perfil(bigint, text, bigint) to authenticated;
