-- Increase the size of a single atomic selection without changing RPC permissions,
-- history, locks or price checks. Abort on an unexpected function definition.
do $migration$
declare
  f record;
  ddl text;
begin
  for f in select * from (values
    ('public.redondear_precios_venta_sigo(uuid,numeric,jsonb)', 'v_total > 25000', 'v_total > 50000'),
    ('public.ajuste_importe_sigo(uuid,text,uuid,numeric,jsonb)', 'total not between 1 and 10000', 'total not between 1 and 50000')
  ) as changes(signature, old_limit, new_limit)
  loop
    ddl := pg_get_functiondef(f.signature::regprocedure);
    if strpos(ddl, f.new_limit) > 0 then continue; end if;
    if strpos(ddl, f.old_limit) = 0 then
      raise exception 'Unexpected selection limit in %', f.signature;
    end if;
    execute replace(ddl, f.old_limit, f.new_limit);
  end loop;
end;
$migration$;
notify pgrst, 'reload schema';
