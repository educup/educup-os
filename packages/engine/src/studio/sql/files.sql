-- A project is dedicated to one organization/app. This gateway never signs arbitrary object paths.
-- Only the subject-qualified object bound to the short-lived assertion can be touched.
create function workspace_store.file_allowed(object_name text, access_kind text) returns boolean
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
      and jwt->>'capability'='storage' and jwt->>'file_digest' ~ '^[a-f0-9]{64}$'
      and object_name=(jwt->>'sub') || '/' || (jwt->>'file_digest')
      and jwt->>'file_action' in ('put','get','remove')
      and (access_kind='get' or jwt->>'file_action'=access_kind)
  )
$$;
revoke all on function workspace_store.file_allowed(text,text) from public, anon;
grant execute on function workspace_store.file_allowed(text,text) to authenticated;
do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then return; end if;
  insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
    values('workspace-private','workspace-private',false,262144,array['application/octet-stream']);
  create policy workspace_get on storage.objects for select to authenticated
    using (bucket_id='workspace-private' and workspace_store.file_allowed(name,'get'));
  create policy workspace_put on storage.objects for insert to authenticated
    with check (bucket_id='workspace-private' and workspace_store.file_allowed(name,'put'));
  create policy workspace_remove on storage.objects for delete to authenticated
    using (bucket_id='workspace-private' and workspace_store.file_allowed(name,'remove'));
end
$$;
