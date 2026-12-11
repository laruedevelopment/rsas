-- Líneas de emergencia de cada aseguradora: los números a los que llama el cliente si le pasa algo.
-- Solo agrega dos columnas opcionales; nada de lo existente cambia.

alter table public.aseguradoras
  add column if not exists linea_emergencia_1 text,
  add column if not exists linea_emergencia_2 text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'aseguradoras_lineas_emergencia_largo') then
    alter table public.aseguradoras
      add constraint aseguradoras_lineas_emergencia_largo
      check (length(linea_emergencia_1) <= 60 and length(linea_emergencia_2) <= 60);
  end if;
end $$;
