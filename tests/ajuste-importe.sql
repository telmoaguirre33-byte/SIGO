-- Synthetic fixtures only. Run as database owner in a transaction.
begin;
do $test$
declare
  u uuid := gen_random_uuid();
  e uuid := gen_random_uuid();
  otro uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  lote uuid := gen_random_uuid();
  lista jsonb := jsonb_build_array(jsonb_build_object('id',a,'precio',100.55),jsonb_build_object('id',b,'precio',10));
begin
  insert into auth.users(id) values(u);
  perform set_config('request.jwt.claim.sub',u::text,true);
  insert into public.empresas(id,nombre) values(e,'QA importe temporal'),(otro,'QA aislamiento temporal');
  insert into public.empresa_usuarios(empresa_id,user_id,rol) values(e,u,'owner'),(otro,u,'seller');
  insert into public.productos(id,empresa_id,nombre,codigo_interno,precio_venta,costo_actual,costo_ultima_compra,stock_actual)
    values(a,e,'QA A',left(a::text,10),100.55,8,7,9),(b,e,'QA B',left(b::text,10),10,8,7,9);
  begin
    perform public.ajuste_importe_sigo(otro,'aplicar',lote,1,lista);
    raise exception 'seller allowed';
  exception when raise_exception then if sqlerrm <> 'FORBIDDEN' then raise; end if; end;
  update public.empresa_usuarios set rol='owner' where empresa_id=otro and user_id=u;
  begin
    perform public.ajuste_importe_sigo(otro,'aplicar',lote,1,lista);
    raise exception 'cross tenant';
  exception when raise_exception then if sqlerrm <> 'PRICE_CHANGED_REFRESH' then raise; end if; end;
  begin
    perform public.ajuste_importe_sigo(e,'aplicar',lote,-11,lista);
    raise exception 'negative accepted';
  exception when raise_exception then if sqlerrm <> 'PRICE_CHANGED_REFRESH' then raise; end if; end;
  perform public.ajuste_importe_sigo(e,'aplicar',lote,2.45,lista);
  if (select count(*) from public.productos where empresa_id=e and precio_venta in (103,12.45)
    and costo_actual=8 and costo_ultima_compra=7 and stock_actual=9) <> 2
    or public.ajuste_importe_sigo(e,'historial')->0->>'cantidad' is distinct from '2'
    then raise exception 'incorrect result'; end if;
  begin
    perform public.ajuste_importe_sigo(e,'aplicar',lote,2.45,lista);
    raise exception 'duplicate';
  exception when raise_exception then if sqlerrm <> 'PRICE_CHANGED_REFRESH' then raise; end if; end;
  perform public.ajuste_importe_sigo(e,'revertir',lote);
  begin
    perform public.ajuste_importe_sigo(e,'aplicar',lote,2.45,lista);
    raise exception 'replayed';
  exception when unique_violation then null; end;
  lote := gen_random_uuid();
  perform public.ajuste_importe_sigo(e,'aplicar',lote,-10,lista);
  if (select precio_venta from public.productos where id=b) <> 0 then raise exception 'zero'; end if;
  update public.productos set precio_venta=99 where empresa_id=e and id=a;
  begin
    perform public.ajuste_importe_sigo(e,'revertir',lote);
    raise exception 'unsafe undo';
  exception when raise_exception then if sqlerrm <> 'PRICE_CHANGED_REFRESH' then raise; end if; end;
  if (select precio_venta from public.productos where id=b) <> 0 then raise exception 'partial undo'; end if;
end;
$test$;
rollback;
select 'QA OK - rollback' as resultado;
