-- Recordatorios para ofrecer un seguro más adelante (por ejemplo, un todo riesgo regalado que vence en un
-- año). Van aparte de las pólizas: no cuentan en el Tablero ni en las cifras, y no son un SOAT ni una RTM.
-- Solo AGREGA una tabla y funciones; no cambia datos existentes. Se puede ejecutar más de una vez.
--
-- Cada recordatorio: a qué cliente, qué ofrecerle, para cuándo, una nota, y de qué póliza viene (si viene
-- de una). Estado: P pendiente, H hecho (ya se le ofreció), D descartado. Nada se borra.
-- Se escribe solo con las funciones de abajo; cualquier usuario con sesión puede verlos y gestionarlos.

create table if not exists recordatorios_oferta (
  id bigint generated always as identity primary key,
  cliente_id bigint not null references clientes(id) on delete cascade,
  poliza_id bigint references polizas(id) on delete set null,
  que_ofrecer text not null check (char_length(que_ofrecer) between 1 and 120),
  fecha date not null,
  nota text check (nota is null or char_length(nota) <= 1000),
  estado text not null default 'P' check (estado in ('P', 'H', 'D')),
  creado_por bigint,
  fcreado timestamptz not null default now(),
  cerrado_por bigint,
  fcerrado timestamptz
);
create index if not exists recordatorios_oferta_estado_fecha on recordatorios_oferta (estado, fecha);
create index if not exists recordatorios_oferta_cliente on recordatorios_oferta (cliente_id);

alter table recordatorios_oferta enable row level security;
drop policy if exists recordatorios_oferta_leer on recordatorios_oferta;
create policy recordatorios_oferta_leer on recordatorios_oferta for select to authenticated using (app_rol() is not null);
revoke all on recordatorios_oferta from anon, authenticated;
grant select on recordatorios_oferta to authenticated;

-- ── Crear ───────────────────────────────────────────────────────────────────
create or replace function recordatorio_oferta_crear(
  p_cliente_id bigint, p_que_ofrecer text, p_fecha date, p_nota text default null, p_poliza_id bigint default null
) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_que text := nullif(btrim(coalesce(p_que_ofrecer, '')), '');
  v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
  v_id bigint;
begin
  if app_rol() is null then
    raise exception 'No tiene permiso para crear recordatorios.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from clientes where id = p_cliente_id) then
    raise exception 'Ese cliente no existe.' using errcode = 'P0001';
  end if;
  if v_que is null or char_length(v_que) > 120 then
    raise exception 'Escriba qué se le va a ofrecer (máximo 120 caracteres).' using errcode = 'P0001';
  end if;
  if p_fecha is null then
    raise exception 'Escriba la fecha del recordatorio.' using errcode = 'P0001';
  end if;
  if v_nota is not null and char_length(v_nota) > 1000 then
    raise exception 'La nota es muy larga (máximo 1000 caracteres).' using errcode = 'P0001';
  end if;
  if p_poliza_id is not null and not exists (select 1 from polizas where id = p_poliza_id and cliente_id = p_cliente_id) then
    raise exception 'La póliza no es de ese cliente.' using errcode = 'P0001';
  end if;

  insert into recordatorios_oferta (cliente_id, poliza_id, que_ofrecer, fecha, nota, creado_por)
  values (p_cliente_id, p_poliza_id, v_que, p_fecha, v_nota, app_usuario_id())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function recordatorio_oferta_crear(bigint, text, date, text, bigint) from public, anon;
grant execute on function recordatorio_oferta_crear(bigint, text, date, text, bigint) to authenticated;

-- ── Editar lo que se ofrece, la fecha o la nota (solo mientras está pendiente) ──
create or replace function recordatorio_oferta_editar(p_id bigint, p_que_ofrecer text, p_fecha date, p_nota text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_que text := nullif(btrim(coalesce(p_que_ofrecer, '')), '');
  v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
begin
  if app_rol() is null then
    raise exception 'No tiene permiso para editar recordatorios.' using errcode = 'P0001';
  end if;
  if v_que is null or char_length(v_que) > 120 then
    raise exception 'Escriba qué se le va a ofrecer (máximo 120 caracteres).' using errcode = 'P0001';
  end if;
  if p_fecha is null then
    raise exception 'Escriba la fecha del recordatorio.' using errcode = 'P0001';
  end if;
  if v_nota is not null and char_length(v_nota) > 1000 then
    raise exception 'La nota es muy larga (máximo 1000 caracteres).' using errcode = 'P0001';
  end if;
  update recordatorios_oferta set que_ofrecer = v_que, fecha = p_fecha, nota = v_nota
   where id = p_id and estado = 'P';
  if not found then
    raise exception 'El recordatorio no existe o ya está cerrado.' using errcode = 'P0001';
  end if;
end;
$$;
revoke all on function recordatorio_oferta_editar(bigint, text, date, text) from public, anon;
grant execute on function recordatorio_oferta_editar(bigint, text, date, text) to authenticated;

-- ── Marcar como hecho (H), descartar (D) o reabrir (P) ───────────────────────
create or replace function recordatorio_oferta_estado(p_id bigint, p_estado text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if app_rol() is null then
    raise exception 'No tiene permiso para cambiar recordatorios.' using errcode = 'P0001';
  end if;
  if p_estado is null or p_estado not in ('P', 'H', 'D') then
    raise exception 'Estado no válido.' using errcode = 'P0001';
  end if;
  update recordatorios_oferta
     set estado = p_estado,
         cerrado_por = case when p_estado = 'P' then null else app_usuario_id() end,
         fcerrado = case when p_estado = 'P' then null else now() end
   where id = p_id;
  if not found then
    raise exception 'El recordatorio no existe.' using errcode = 'P0001';
  end if;
end;
$$;
revoke all on function recordatorio_oferta_estado(bigint, text) from public, anon;
grant execute on function recordatorio_oferta_estado(bigint, text) to authenticated;
