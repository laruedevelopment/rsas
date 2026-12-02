-- Consulta del RUNT por placa (Croma): ficha del vehículo y control del cupo mensual.
-- Solo AGREGA tablas y una función. Se puede correr más de una vez.
-- La escritura la hace únicamente la Edge Function "consultar-runt" (service_role);
-- los usuarios de la aplicación solo leen.

create table if not exists vehiculos_runt (
  placa text primary key check (placa ~ '^[A-Z0-9]{5,7}$'),
  encontrado boolean not null,
  consultado_en timestamptz not null default now(),
  usuario_id bigint,
  tipo_documento text,
  documento text,
  soat_vence date,
  soat_aseguradora text,
  soat_numero text,
  rtm_vence date,                                  -- revisión técnico-mecánica
  datos jsonb not null default '{}'::jsonb         -- ficha: vehículo, RC, prendas, limitaciones…
);

create table if not exists runt_consultas (
  id bigint generated always as identity primary key,
  placa text not null,
  usuario_id bigint,
  -- P en proceso · O encontrado · N no encontrado · T sin respuesta a tiempo (pudo cobrarse) · E error (no se cobra)
  estado text not null default 'P' check (estado in ('P', 'O', 'N', 'T', 'E')),
  detalle text,
  fcreado timestamptz not null default now(),
  ffin timestamptz
);
create index if not exists runt_consultas_fecha on runt_consultas (fcreado desc);

-- Aparta un cupo del mes antes de llamar a Croma. Devuelve el id de la consulta,
-- null si ya se llegó al tope y 0 si esa placa se está consultando en este momento.
create or replace function runt_reservar_cupo(p_usuario bigint, p_placa text, p_tope int)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_usadas int;
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext('runt_reservar_cupo'));
  if exists (select 1 from runt_consultas where placa = p_placa and estado = 'P' and fcreado > now() - interval '3 minutes') then
    return 0;
  end if;
  select count(*) into v_usadas from runt_consultas
   where fcreado >= date_trunc('month', now()) and estado <> 'E';
  if v_usadas >= p_tope then
    return null;
  end if;
  insert into runt_consultas (placa, usuario_id) values (p_placa, p_usuario) returning id into v_id;
  return v_id;
end;
$$;

alter table vehiculos_runt enable row level security;
alter table runt_consultas enable row level security;

revoke all on vehiculos_runt, runt_consultas from anon, authenticated;
grant select on vehiculos_runt, runt_consultas to authenticated;
grant all on vehiculos_runt, runt_consultas to service_role;

drop policy if exists vehiculos_runt_lectura on vehiculos_runt;
create policy vehiculos_runt_lectura on vehiculos_runt for select to authenticated
  using ((select app_rol()) is not null);
drop policy if exists runt_consultas_lectura on runt_consultas;
create policy runt_consultas_lectura on runt_consultas for select to authenticated
  using ((select app_rol()) is not null);

revoke all on function runt_reservar_cupo(bigint, text, int) from public, anon, authenticated;
grant execute on function runt_reservar_cupo(bigint, text, int) to service_role;
