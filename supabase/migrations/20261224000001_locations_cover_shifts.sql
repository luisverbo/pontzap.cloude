-- Turnos da cobertura por condomínio: [{ "start": "08:00", "end": "14:30" }, ...].
-- Um turno é o caso comum; dois quando a piscina tem manhã e tarde. Passou do
-- fim do turno = hora extra da parceira. cover_start_time/cover_end_time
-- continuam preenchidos só quando há um turno.
ALTER TABLE public.locations ADD COLUMN IF NOT EXISTS cover_shifts JSONB NOT NULL DEFAULT '[]'::jsonb;
UPDATE public.locations SET cover_shifts = jsonb_build_array(jsonb_build_object(
  'start', COALESCE(left(cover_start_time::text, 5), ''), 'end', left(cover_end_time::text, 5)))
WHERE cover_end_time IS NOT NULL AND cover_shifts = '[]'::jsonb;
