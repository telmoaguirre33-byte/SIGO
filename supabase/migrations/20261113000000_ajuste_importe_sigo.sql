-- One immutable snapshot per batch. Only the reversal metadata can be added by the RPC.
create table public.ajustes_importe_sigo (
  empresa_id uuid not null,
  id uuid not null,
  autor uuid not null,
  fecha timestamptz not null default clock_timestamp(),
  importe numeric not null,
  detalle jsonb not null,
  revertido_por uuid,
  revertido_en timestamptz,
  primary key (empresa_id, id)
);
create index on public.ajustes_importe_sigo (empresa_id, fecha desc);
alter table public.ajustes_importe_sigo enable row level security;
revoke all on public.ajustes_importe_sigo from public, anon, authenticated;

create function public.ajuste_importe_sigo(
  p_empresa_id uuid, p_accion text, p_id uuid default null,
  p_importe numeric default null, p_productos jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  lote public.ajustes_importe_sigo%rowtype;
  seleccion jsonb;
  total integer;
  filas integer;
  cambios jsonb;
  deshacer boolean := p_accion = 'revertir';
begin
  if actor is null or not coalesce(
    public.tiene_permiso_empresa(p_empresa_id, 'products.write') and (
      public.tiene_permiso_empresa(p_empresa_id, 'price_lists.read') or
      public.tiene_permiso_empresa(p_empresa_id, 'sales.read') or
      public.tiene_permiso_empresa(p_empresa_id, 'sales.write')), false)
  then raise exception 'FORBIDDEN'; end if;

  if p_accion = 'historial' then
    return (select coalesce(jsonb_agg(h order by h.fecha desc), '[]'::jsonb) from (
      select id, fecha, importe, jsonb_array_length(detalle) as cantidad, revertido_en
      from public.ajustes_importe_sigo where empresa_id = p_empresa_id
      order by fecha desc limit 20
    ) h);
  end if;
  if p_id is null then raise exception 'BATCH_INVALID'; end if;
  if deshacer then
    select * into lote from public.ajustes_importe_sigo
      where empresa_id = p_empresa_id and id = p_id for update;
    if not found or lote.revertido_en is not null then raise exception 'BATCH_INVALID'; end if;
    seleccion := lote.detalle;
  elsif p_accion = 'aplicar' then
    if p_importe is null or abs(p_importe) not between 0.01 and 9999999999.99
      or round(p_importe,2) <> p_importe or jsonb_typeof(p_productos) is distinct from 'array'
    then raise exception 'AMOUNT_INVALID'; end if;
    seleccion := p_productos;
  else raise exception 'ACTION_INVALID';
  end if;

  total := jsonb_array_length(seleccion);
  if total not between 1 and 10000 or (select count(distinct s.id)
    from jsonb_to_recordset(seleccion) s(id uuid)) <> total
  then raise exception 'SELECTION_INVALID'; end if;

  perform p.id from public.productos p
    join jsonb_to_recordset(seleccion) s(id uuid) on s.id = p.id
    where p.empresa_id = p_empresa_id and p.activo
      and upper(btrim(coalesce(p.categoria,''))) <> 'NO_VENDIBLE'
    order by p.id for update of p;
  get diagnostics filas = row_count;
  if filas <> total then raise exception 'PRICE_CHANGED_REFRESH'; end if;

  -- Ignore any client-supplied target price. Reversal only uses the stored snapshot.
  with modificados as (
    update public.productos p set precio_venta =
      case when deshacer then s.anterior else p.precio_venta + p_importe end
    from jsonb_to_recordset(seleccion)
      s(id uuid, precio numeric, anterior numeric, version text, actualizado timestamptz)
    where p.empresa_id = p_empresa_id and p.id = s.id
      and p.precio_venta = s.precio and p.precio_venta >= 0
      and p.costo_actual is not null and p.costo_ultima_compra is not null
      and case when deshacer then p.xmin::text = s.version and p.updated_at = s.actualizado
               else p.precio_venta + p_importe >= 0 end
    returning p.id, s.precio as anterior, p.precio_venta as precio,
              p.xmin::text as version, p.updated_at as actualizado
  ) select count(*), jsonb_agg(m) into filas, cambios from modificados m;
  if filas <> total then raise exception 'PRICE_CHANGED_REFRESH'; end if;

  if deshacer then
    update public.ajustes_importe_sigo set revertido_en = clock_timestamp(), revertido_por = actor
      where empresa_id = p_empresa_id and id = p_id;
  else
    -- The primary key also rolls back a replay after a reversal.
    insert into public.ajustes_importe_sigo(empresa_id,id,autor,importe,detalle)
      values (p_empresa_id,p_id,actor,p_importe,cambios);
  end if;
  return jsonb_build_object('cantidad', filas, 'id', p_id);
end;
$$;
revoke all on function public.ajuste_importe_sigo(uuid,text,uuid,numeric,jsonb) from public, anon;
grant execute on function public.ajuste_importe_sigo(uuid,text,uuid,numeric,jsonb) to authenticated;
notify pgrst, 'reload schema';
