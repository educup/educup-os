-- Applied only inside one app's dedicated project. Only public is exposed to PostgREST.
-- Every RPC obtains a new server assertion after membership, scope, team and receipt checks.
create schema workspace_store;
create schema workspace_schema;
revoke all on schema workspace_store, workspace_schema from public, anon, authenticated;
grant usage on schema workspace_store to authenticated;

create table workspace_store.binding (
  singleton boolean primary key default true check(singleton),
  issuer text not null, organization_id uuid not null, application_id uuid not null
);
revoke all on workspace_store.binding from public, anon, authenticated;

create function workspace_store.claims() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select nullif(current_setting('request.jwt.claims', true), '')::jsonb
$$;
create function workspace_store.allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from workspace_store.binding b cross join (select workspace_store.claims() as jwt) s
    where jwt->>'iss'=b.issuer and jwt->>'aud'=b.issuer
      and jwt->>'org_id'=b.organization_id::text and jwt->>'app_id'=b.application_id::text
      and jwt->>'environment'='production' and jwt->>'role'='authenticated'
      and (jwt->>'exp')::bigint>extract(epoch from clock_timestamp())
      and (jwt->>'exp')::bigint-(jwt->>'iat')::bigint between 1 and 60
      and (jwt->>'iat')::bigint<=extract(epoch from clock_timestamp())+5
      and (jwt->>'release_id')::uuid is not null and (jwt->>'sub')::uuid is not null
      and jwt->>'collection' ~ '^[a-z][a-z0-9_]{0,47}$'
      and (
        (jwt->>'operation' in ('list','get') and jwt->>'permission' in ('team','run') and jwt->>'phase'='read')
        or (jwt->>'phase' in ('check','commit') and (jwt->>'receipt')::uuid is not null and (
          (jwt->>'operation'='decide' and jwt->>'permission'='decide')
          or (jwt->>'operation' in ('create','update','delete') and jwt->>'permission'='records')
        ))
      )
  )
$$;

create table workspace_store.records (
  id uuid primary key,
  collection text not null,
  owner_id uuid not null,
  team_id uuid,
  revision integer not null default 1 check (revision>0),
  status text not null default 'pending' check(status in ('pending','approved','rejected')),
  fields jsonb not null check(jsonb_typeof(fields)='object' and not (fields ?| array['status','ownerId'])),
  updated_at timestamptz not null default clock_timestamp()
);
create index records_personal on workspace_store.records(collection, owner_id, updated_at desc, id desc);
create index records_team on workspace_store.records(collection, team_id, updated_at desc, id desc);
create table workspace_store.effects (
  receipt uuid primary key,
  actor uuid not null,
  collection text not null,
  operation text not null,
  arguments jsonb not null,
  result jsonb not null
);
revoke all on workspace_store.records, workspace_store.effects from public, anon, authenticated;
grant select,insert,update,delete on workspace_store.records to authenticated;
grant select,insert on workspace_store.effects to authenticated;
alter table workspace_store.records enable row level security;
alter table workspace_store.effects enable row level security;
alter table workspace_store.records force row level security;
alter table workspace_store.effects force row level security;
create function workspace_store.visible(owner_id uuid, team_id uuid, collection text) returns boolean
language sql stable security invoker set search_path = '' as $$
  select workspace_store.allowed() and jwt->>'collection'=$3
    and case when jwt->>'permission' in ('team','decide')
      then $2 is not null and (jwt->'teams') ? $2::text
      else jwt->>'sub'=$1::text end
  from (select workspace_store.claims() jwt) s
$$;
create policy read_records on workspace_store.records for select to authenticated
  using (workspace_store.visible(owner_id,team_id,collection));
create policy new_records on workspace_store.records for insert to authenticated with check (
  workspace_store.visible(owner_id,team_id,collection) and status='pending' and revision=1
  and workspace_store.claims()->>'phase'='commit' and workspace_store.claims()->>'operation'='create'
  and id::text=workspace_store.claims()->>'receipt'
  and (team_id is null or (workspace_store.claims()->'teams') ? team_id::text)
);
create policy change_records on workspace_store.records for update to authenticated using (
  workspace_store.visible(owner_id,team_id,collection) and status='pending'
  and workspace_store.claims()->>'phase'='commit'
  and (workspace_store.claims()->>'operation'='update' or
    (workspace_store.claims()->>'operation'='decide' and owner_id::text<>workspace_store.claims()->>'sub'))
) with check (
  workspace_store.visible(owner_id,team_id,collection)
  and (team_id is null or (workspace_store.claims()->'teams') ? team_id::text)
  and case workspace_store.claims()->>'operation'
    when 'decide' then status in ('approved','rejected') and owner_id::text<>workspace_store.claims()->>'sub'
    when 'update' then status='pending' else false end
);
create policy remove_records on workspace_store.records for delete to authenticated using (
  workspace_store.visible(owner_id,team_id,collection) and status='pending'
  and workspace_store.claims()->>'phase'='commit' and workspace_store.claims()->>'operation'='delete'
);
create policy own_effects on workspace_store.effects for all to authenticated using (
  workspace_store.allowed() and workspace_store.claims()->>'phase'='commit'
  and receipt::text=workspace_store.claims()->>'receipt' and actor::text=workspace_store.claims()->>'sub'
  and collection=workspace_store.claims()->>'collection' and operation=workspace_store.claims()->>'operation'
);

create function workspace_store.present(r workspace_store.records) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object('id', r.id, 'ownerId', r.owner_id, 'fields', r.fields, 'revision', r.revision, 'status', r.status)
$$;

create function public.workspace_operation(payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  jwt jsonb:=workspace_store.claims();
  actor_id uuid:=(jwt->>'sub')::uuid;
  op text:=jwt->>'operation';
  bucket text:=jwt->>'collection';
  effect_id uuid:=(jwt->>'receipt')::uuid;
  applying boolean:=jwt->>'phase'='commit';
  r workspace_store.records;
  e workspace_store.effects;
  answer jsonb;
begin
  if not workspace_store.allowed() or jsonb_typeof(payload) is distinct from 'object' then
    raise insufficient_privilege;
  end if;
  if op='list' then
    select jsonb_build_object('items', coalesce(jsonb_agg(workspace_store.present(x::workspace_store.records) order by x.updated_at desc,x.id desc),'[]'::jsonb))
    into answer from (select * from workspace_store.records where collection=bucket order by updated_at desc,id desc limit 100) x;
    return answer;
  end if;
  if op='get' then
    select * into strict r from workspace_store.records where collection=bucket and id=(payload->>'id')::uuid;
    return workspace_store.present(r);
  end if;
  if applying then
    perform pg_advisory_xact_lock(hashtextextended(effect_id::text,0));
    select * into e from workspace_store.effects where receipt=effect_id;
    if found then
      if e.arguments<>payload then raise exception 'receipt mismatch'; end if;
      return e.result;
    end if;
  end if;
  if op='create' then
    r.id:=effect_id; r.collection:=bucket; r.owner_id:=actor_id;
    r.fields:=payload; r.revision:=1; r.status:='pending';
  else
    if applying then
      select * into strict r from workspace_store.records where collection=bucket and id=(payload->>'id')::uuid for update;
    else
      select * into strict r from workspace_store.records where collection=bucket and id=(payload->>'id')::uuid;
    end if;
    if r.status<>'pending' or r.revision is distinct from (payload->>'revision')::int then raise exception 'stale record'; end if;
    if op='decide' then
      if r.owner_id=actor_id or coalesce(payload->>'decision','') not in ('approved','rejected') then raise insufficient_privilege; end if;
      r.status:=payload->>'decision';
    elsif op='update' then
      r.fields:=payload->'fields';
    elsif op='delete' then
      if applying then delete from workspace_store.records where id=r.id; if not found then raise insufficient_privilege; end if; end if;
      answer:=jsonb_build_object('id',r.id);
    else
      raise insufficient_privilege;
    end if;
    r.revision:=r.revision+1;
  end if;
  if op in ('create','update') then
    if jsonb_typeof(r.fields) is distinct from 'object' or r.fields ?| array['status','ownerId'] then raise insufficient_privilege; end if;
    r.team_id:=(r.fields->>'teamId')::uuid;
    if r.team_id is not null and not coalesce((jwt->'teams') ? r.team_id::text,false) then raise insufficient_privilege; end if;
  end if;
  if applying and op='create' then
    insert into workspace_store.records(id,collection,owner_id,team_id,fields) values(r.id,bucket,actor_id,r.team_id,r.fields);
  elsif applying and op in ('update','decide') then
    update workspace_store.records set fields=r.fields,team_id=r.team_id,revision=r.revision,status=r.status,updated_at=clock_timestamp() where id=r.id;
    if not found then raise insufficient_privilege; end if;
  end if;
  if answer is null then answer:=workspace_store.present(r); end if;
  if applying then insert into workspace_store.effects values(effect_id,actor_id,bucket,op,payload,answer); end if;
  return answer;
exception when no_data_found then
  raise insufficient_privilege;
end $$;

revoke all on all functions in schema workspace_store from public,anon,authenticated;
grant execute on all functions in schema workspace_store to authenticated;
revoke all on function public.workspace_operation(jsonb) from public,anon,authenticated;
grant execute on function public.workspace_operation(jsonb) to authenticated;
notify pgrst,'reload schema';
