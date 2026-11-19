-- Seguimiento de renovaciones: por cada póliza próxima a vencer, el personal marca a quién
-- ya se llamó y en qué va (por recordar, contactado, renovará, renovada, no renueva).
-- Solo agrega tablas nuevas: no toca polizas ni nada existente.

create table if not exists seguimientos_renovacion (
  poliza_id bigint primary key references polizas(id) on delete cascade,
  estado text not null default 'P' check (estado in ('P', 'C', 'R', 'F', 'N')),
  nota text,
  proximo_contacto date,
  usuario_id bigint,
  factualizado timestamptz not null default now()
);

create table if not exists seguimientos_renovacion_hist (
  id bigint generated always as identity primary key,
  poliza_id bigint not null references polizas(id) on delete cascade,
  estado text not null,
  nota text,
  usuario_id bigint,
  fcreado timestamptz not null default now()
);
create index if not exists seguimientos_renovacion_hist_poliza on seguimientos_renovacion_hist (poliza_id, fcreado desc);

alter table seguimientos_renovacion enable row level security;
alter table seguimientos_renovacion_hist enable row level security;

revoke all on seguimientos_renovacion, seguimientos_renovacion_hist from anon;
grant select on seguimientos_renovacion, seguimientos_renovacion_hist to authenticated;

drop policy if exists seguimientos_renovacion_lectura on seguimientos_renovacion;
create policy seguimientos_renovacion_lectura on seguimientos_renovacion for select to authenticated
  using ((select app_rol()) is not null);
drop policy if exists seguimientos_renovacion_hist_lectura on seguimientos_renovacion_hist;
create policy seguimientos_renovacion_hist_lectura on seguimientos_renovacion_hist for select to authenticated
  using ((select app_rol()) is not null);

-- Guardar solo por esta función: valida el estado, registra quién y deja historial.
create or replace function seguimiento_renovacion_guardar(
  p_poliza_id bigint, p_estado text, p_nota text default null, p_proximo date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
begin
  if app_rol() is null then
    raise exception 'No tiene permiso para registrar seguimientos.' using errcode = 'P0001';
  end if;
  if p_estado is null or p_estado not in ('P', 'C', 'R', 'F', 'N') then
    raise exception 'Estado de seguimiento no válido.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from polizas where id = p_poliza_id) then
    raise exception 'La póliza no existe.' using errcode = 'P0001';
  end if;
  if v_nota is not null and length(v_nota) > 500 then
    raise exception 'La nota es muy larga (máximo 500 caracteres).' using errcode = 'P0001';
  end if;

  insert into seguimientos_renovacion (poliza_id, estado, nota, proximo_contacto, usuario_id, factualizado)
  values (p_poliza_id, p_estado, v_nota, p_proximo, app_usuario_id(), now())
  on conflict (poliza_id) do update
    set estado = excluded.estado, nota = excluded.nota, proximo_contacto = excluded.proximo_contacto,
        usuario_id = excluded.usuario_id, factualizado = excluded.factualizado;

  insert into seguimientos_renovacion_hist (poliza_id, estado, nota, usuario_id)
  values (p_poliza_id, p_estado, v_nota, app_usuario_id());
end;
$$;

revoke all on function seguimiento_renovacion_guardar(bigint, text, text, date) from public, anon;
grant execute on function seguimiento_renovacion_guardar(bigint, text, text, date) to authenticated;
