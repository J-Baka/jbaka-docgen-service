-- Least-privilege runtime role + Row Level Security.
--
-- On Supabase every table in `public` is reachable through the auto-generated Data API
-- (PostgREST) as the `anon` and `authenticated` roles. This service never uses that API,
-- so RLS is enabled with policies for `docgen_app` only: the API and worker connect as
-- docgen_app, and the Data API sees no rows at all.
--
-- Locally the compose stack connects as the table owner, which bypasses RLS, so nothing
-- changes there. Migrations run as the owner (postgres on Supabase).

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'docgen_app') then
    create role docgen_app nologin;  -- LOGIN + password are set per environment, never in a migration
  end if;
end
$$;

grant usage on schema public to docgen_app;
grant select, insert, update, delete on templates, template_mappings, generations to docgen_app;

alter table templates enable row level security;
alter table template_mappings enable row level security;
alter table generations enable row level security;
alter table schema_migrations enable row level security;

create policy docgen_app_all on templates for all to docgen_app using (true) with check (true);
create policy docgen_app_all on template_mappings for all to docgen_app using (true) with check (true);
create policy docgen_app_all on generations for all to docgen_app using (true) with check (true);

-- Defense in depth on Supabase: take the Data API roles' default grants away entirely.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on templates, template_mappings, generations, schema_migrations from anon, authenticated;
  end if;
end
$$;

-- Trigger functions should not resolve names through a caller-controlled search_path.
alter function notify_generation_queued() set search_path = '';
