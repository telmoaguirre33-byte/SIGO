-- COMERCIAL. La fecha informa, nunca suspende. No se modifica el historial de pagos.
create schema sigo_acceso;
revoke all on schema sigo_acceso from public, anon, authenticated;

create table sigo_acceso.fechas (
  empresa_id uuid primary key references public.empresas on delete cascade,
  vence date not null
);
create table sigo_acceso.auditoria (
  id bigint generated always as identity primary key,
  momento timestamptz not null default now(),
  actor uuid default auth.uid(),
  empresa_id uuid not null,
  usuario uuid,
  detalle text not null,
  anterior text,
  nuevo text
);
revoke all on all tables in schema sigo_acceso from public, anon, authenticated;

create view sigo_acceso.estado as
select e.id, e.nombre, e.created_by, e.activa,
  case when e.activa is not true then 'Empresa suspendida manualmente'
       when c.bloqueada then 'Acceso comercial suspendido' end motivo,
  coalesce(c.fecha_proximo_pago, f.vence,
    case when coalesce(u.created_at,e.created_at) >= timestamptz '2026-09-20 17:00:00+00'
    then ((coalesce(u.created_at,e.created_at) + interval '720 hours') at time zone 'America/Argentina/Buenos_Aires')::date end) vence
from public.empresas e
left join auth.users u on u.id=e.created_by
left join sigo_acceso.fechas f on f.empresa_id=e.id
left join lateral (
  select fecha_proximo_pago, (habilitado is false or lower(estado) in ('suspended','suspendido','blocked','bloqueado')) bloqueada
  from public.sigo_clientes_comerciales where empresa_id=e.id order by updated_at desc, user_id limit 1
) c on true;

create view sigo_acceso.miembros as
select s.id, s.nombre, eu.user_id, eu.rol,
  coalesce(s.motivo, case when eu.activo is not true then 'Usuario deshabilitado en la empresa'
    when u.banned_until > now() then 'Usuario bloqueado en Autenticación'
    end) motivo
from sigo_acceso.estado s join public.empresa_usuarios eu on eu.empresa_id=s.id
join auth.users u on u.id=eu.user_id;

create or replace function public.mis_empresas_sigo()
returns table(empresa_id uuid, nombre text, razon_social text, rol text)
language sql stable security definer set search_path='' as $$
  select m.id,m.nombre,e.razon_social,m.rol from sigo_acceso.miembros m
  join public.empresas e on e.id=m.id
  where m.user_id=auth.uid() and m.motivo is null order by m.nombre
$$;

create function public.sigo_mis_bloqueos() returns table(motivo text)
language sql stable security definer set search_path='' as $$
  select distinct m.motivo from sigo_acceso.miembros m where m.user_id=auth.uid() and m.motivo is not null
$$;

create function public.matriz_accesos_sigo()
returns table(empresa_id uuid,motivo text,titular text,vence date,vencida boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  if public.es_superadmin_sigo() is not true then raise exception 'FORBIDDEN'; end if;
  return query select s.id,s.motivo,
    case when m.user_id is null then 'Titular sin membresía' else m.motivo end,
    s.vence,coalesce(s.vence <= (now() at time zone 'America/Argentina/Buenos_Aires')::date,false)
  from sigo_acceso.estado s left join sigo_acceso.miembros m on m.id=s.id and m.user_id=s.created_by;
end $$;

create or replace function sigo_aviso_privado.vencida(p_empresa_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from sigo_acceso.estado s join sigo_acceso.miembros m on m.id=s.id
    where s.id=p_empresa_id and m.user_id=auth.uid() and m.motivo is null
    and s.vence <= (now() at time zone 'America/Argentina/Buenos_Aires')::date)
$$;

create function public.matriz_vencimiento_sigo(p_empresa_id uuid,p_fecha date)
returns void language plpgsql security definer set search_path='' as $$
declare previa date;
begin
  if public.es_superadmin_sigo() is not true then raise exception 'FORBIDDEN'; end if;
  if p_fecha is null or not isfinite(p_fecha) then raise exception 'INVALID_DATE'; end if;
  perform 1 from public.empresas where id=p_empresa_id for update;
  select vence into strict previa from sigo_acceso.estado where id=p_empresa_id;
  update public.sigo_clientes_comerciales set fecha_proximo_pago=p_fecha,updated_at=now()
  where user_id=(select user_id from public.sigo_clientes_comerciales where empresa_id=p_empresa_id order by updated_at desc,user_id limit 1)
    and empresa_id=p_empresa_id;
  if not found then
    insert into sigo_acceso.fechas values(p_empresa_id,p_fecha)
    on conflict(empresa_id) do update set vence=excluded.vence;
  end if;
  insert into sigo_acceso.auditoria(empresa_id,detalle,anterior,nuevo) values(p_empresa_id,'Vencimiento',previa::text,p_fecha::text);
end $$;

create or replace function public.matriz_actualizar_estado_empresa_sigo(p_empresa_id uuid,p_activa boolean)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if public.es_superadmin_sigo() is not true then raise exception 'FORBIDDEN'; end if;
  if p_activa is null then raise exception 'INVALID_ARGUMENT'; end if;
  update public.empresas set activa=p_activa,updated_at=now() where id=p_empresa_id;
  if not found then raise exception 'EMPRESA_NOT_FOUND'; end if;
  if p_activa then
    update public.sigo_clientes_comerciales set habilitado=true,estado='active',updated_at=now()
    where empresa_id=p_empresa_id and (habilitado is false or lower(estado) in ('suspended','suspendido','blocked','bloqueado'));
  end if;
  return true;
end $$;

create function sigo_acceso.registrar(p_id uuid,p_usuario uuid,p_detalle text,p_bloqueo boolean)
returns void language plpgsql security definer set search_path='' as $$
declare evento bigint;
begin
  insert into sigo_acceso.auditoria(empresa_id,usuario,detalle) values(p_id,p_usuario,p_detalle) returning id into evento;
  if p_bloqueo then
    insert into public.sigo_admin_notifications(event_key,title,body)
    select 'bloqueo:'||evento,'SIGO · Acceso bloqueado',nombre||' · '||p_detalle from public.empresas where id=p_id;
  end if;
end $$;

create function sigo_acceso.cambio() returns trigger language plpgsql security definer set search_path='' as $$
declare fila record; bloqueo boolean;
begin
  if tg_table_name='empresas' then
    perform sigo_acceso.registrar(new.id,null,case when new.activa then 'Empresa reactivada' else 'Empresa suspendida manualmente' end,not new.activa);
  elsif tg_table_name='empresa_usuarios' then
    perform sigo_acceso.registrar(new.empresa_id,new.user_id,case when new.activo then 'Usuario reactivado' else 'Usuario deshabilitado en la empresa' end,not new.activo);
  elsif tg_table_name='users' then
    bloqueo:=coalesce(new.banned_until>now(),false);
    for fila in select empresa_id from public.empresa_usuarios where user_id=new.id loop
      perform sigo_acceso.registrar(fila.empresa_id,new.id,case when bloqueo then 'Usuario bloqueado en Autenticación' else 'Fin del bloqueo de Autenticación' end,bloqueo);
    end loop;
  elsif new.empresa_id is not null then
    bloqueo:=new.habilitado is false or coalesce(lower(new.estado) in ('suspended','suspendido','blocked','bloqueado'),false);
    if bloqueo or tg_op='UPDATE' then
      perform sigo_acceso.registrar(new.empresa_id,new.user_id,case when bloqueo then 'Acceso comercial suspendido' else 'Acceso comercial habilitado' end,bloqueo);
    end if;
  end if;
  return new;
end $$;
create trigger sigo_estado_empresa after update of activa on public.empresas for each row when(old.activa is distinct from new.activa) execute function sigo_acceso.cambio();
create trigger sigo_estado_usuario after update of activo on public.empresa_usuarios for each row when(old.activo is distinct from new.activo) execute function sigo_acceso.cambio();
create trigger sigo_estado_auth after update of banned_until on auth.users for each row when(old.banned_until is distinct from new.banned_until) execute function sigo_acceso.cambio();
create trigger sigo_estado_comercial after insert or update of estado,habilitado on public.sigo_clientes_comerciales for each row execute function sigo_acceso.cambio();

revoke all on all functions in schema sigo_acceso from public,anon,authenticated;
revoke all on function public.sigo_mis_bloqueos(),public.matriz_accesos_sigo(),public.matriz_vencimiento_sigo(uuid,date),public.matriz_actualizar_estado_empresa_sigo(uuid,boolean) from public,anon;
grant execute on function public.sigo_mis_bloqueos(),public.matriz_accesos_sigo(),public.matriz_vencimiento_sigo(uuid,date),public.matriz_actualizar_estado_empresa_sigo(uuid,boolean) to authenticated;

-- La tarea diaria usa la misma fecha que Matriz, incluso después de una prórroga.
create or replace function public.sigo_generar_avisos_vencimiento_admin()
returns integer language plpgsql security definer set search_path='' as $$
declare total integer;
begin
  with avisos as (
    select id,vence,vence-(now() at time zone 'America/Argentina/Buenos_Aires')::date dias
    from sigo_acceso.estado s where motivo is null and exists (
      select from sigo_acceso.miembros m where m.id=s.id and m.rol='owner' and m.motivo is null
    )
  )
  insert into public.sigo_admin_notifications(event_key,title,body)
  select 'vencimiento:'||id||':'||vence||':'||dias,'SIGO Gestión',
    case when dias=0 then 'Hoy vence una cuenta.' else 'Una cuenta vence en '||dias||' días.' end
  from avisos where dias in (10,5,3,1,0)
  on conflict(event_key) do nothing;
  get diagnostics total=row_count;
  return total;
end $$;
