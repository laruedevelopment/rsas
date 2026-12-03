-- Recordatorio de SOAT automático: cuando el RUNT dice cuándo vence, queda UN recordatorio por
-- placa (se crea o se le actualiza la fecha), para que salga en Vencimientos sin digitarlo.
-- Solo AGREGA una función (la llama la Edge Function consultar-runt). Se puede correr más de una vez.

create or replace function soat_recordatorio_guardar(p_poliza_id bigint, p_placa text, p_vence date, p_usuario bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_placa text := regexp_replace(upper(coalesce(p_placa, '')), '[^A-Z0-9]', '', 'g');
  v_origen polizas%rowtype;
  v_producto bigint;
  v_ramo bigint;
  v_aseg bigint;
  v_id bigint;
  v_vence date;
begin
  if length(v_placa) < 5 or p_vence is null then
    return jsonb_build_object('accion', 'ninguna', 'motivo', 'datos');
  end if;
  -- Un SOAT vencido hace mucho no genera recordatorio.
  if p_vence < current_date - 90 then
    return jsonb_build_object('accion', 'ninguna', 'motivo', 'vencido_hace_mucho');
  end if;
  select * into v_origen from polizas where id = p_poliza_id and eliminada_en is null;
  if not found or v_origen.cliente_id is null then
    return jsonb_build_object('accion', 'ninguna', 'motivo', 'sin_poliza');
  end if;

  perform pg_advisory_xact_lock(hashtext('soat_recordatorio_' || v_placa));

  -- ¿Ya hay un SOAT o recordatorio de esta placa para este ciclo (o uno posterior)?
  select p.id, p.ffin_poliza::date into v_id, v_vence
    from polizas p
    left join ramos r on r.id = p.ramo_id
    left join productos pr on pr.id = p.producto_id
   where p.eliminada_en is null
     and coalesce(p.estado_poliza_id, '') <> 'A'
     and (upper(coalesce(r.nombre_ramo, '')) = 'SOAT' or upper(coalesce(pr.nombre_prod, '')) like '%SOAT%')
     and regexp_replace(upper(coalesce(p.bien_asegurado, '')), '[^A-Z0-9]', '', 'g') = v_placa
     and p.ffin_poliza::date >= p_vence - 30
   order by p.ffin_poliza desc, p.id desc
   limit 1;
  if v_id is not null then
    return jsonb_build_object('accion', 'ya_estaba', 'id', v_id, 'vence', v_vence);
  end if;

  -- Un recordatorio vacío (sin número ni prima) de este cliente: se le pone la fecha nueva.
  select p.id into v_id
    from polizas p
    left join ramos r on r.id = p.ramo_id
    left join productos pr on pr.id = p.producto_id
   where p.eliminada_en is null
     and coalesce(p.estado_poliza_id, '') <> 'A'
     and p.cliente_id = v_origen.cliente_id
     and (upper(coalesce(r.nombre_ramo, '')) = 'SOAT' or upper(coalesce(pr.nombre_prod, '')) like '%SOAT%')
     and regexp_replace(upper(coalesce(p.bien_asegurado, '')), '[^A-Z0-9]', '', 'g') = v_placa
     and coalesce(btrim(p.nro_poliza), '') = ''
     and coalesce(p.prima_poliza, 0) = 0
   order by p.ffin_poliza desc nulls last, p.id desc
   limit 1;
  if v_id is not null then
    update polizas set ffin_poliza = p_vence, fultmod = now() where id = v_id;
    return jsonb_build_object('accion', 'actualizado', 'id', v_id, 'vence', p_vence);
  end if;

  select pr.id, pr.ramo_id, pr.aseguradora_id into v_producto, v_ramo, v_aseg
    from productos pr
    join ramos r on r.id = pr.ramo_id
   where upper(r.nombre_ramo) = 'SOAT' and r.estado_ramo and pr.estado_prod and pr.nombre_prod ~* 'rec\s*soat'
   order by pr.id
   limit 1;
  if v_producto is null then
    return jsonb_build_object('accion', 'ninguna', 'motivo', 'sin_producto');
  end if;

  insert into polizas (cliente_id, asesor_id, intermediario_id, ramo_id, producto_id, aseg_id, bien_asegurado,
                       ffin_poliza, prima_poliza, valor_poliza, vlrprimapagada_poliza, obs_poliza, usuario_id)
  values (v_origen.cliente_id, v_origen.asesor_id, v_origen.intermediario_id, v_ramo, v_producto, v_aseg, v_placa,
          p_vence, 0, 0, 0, 'Recordatorio creado automáticamente con la fecha del RUNT', p_usuario)
  returning id into v_id;
  return jsonb_build_object('accion', 'creado', 'id', v_id, 'vence', p_vence);
end;
$$;

revoke all on function soat_recordatorio_guardar(bigint, text, date, bigint) from public, anon, authenticated;
grant execute on function soat_recordatorio_guardar(bigint, text, date, bigint) to service_role;
