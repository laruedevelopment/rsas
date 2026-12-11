-- Línea de atención del SOAT de cada aseguradora (suele ser distinta de la de sus otras pólizas).
-- Solo agrega dos columnas opcionales.

alter table public.aseguradoras
  add column if not exists linea_soat_1 text,
  add column if not exists linea_soat_2 text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'aseguradoras_lineas_soat_largo') then
    alter table public.aseguradoras
      add constraint aseguradoras_lineas_soat_largo
      check (length(linea_soat_1) <= 60 and length(linea_soat_2) <= 60);
  end if;
end $$;
