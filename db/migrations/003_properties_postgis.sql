-- Sample rental listings for the portfolio's property map, searched with PostGIS.

-- Supabase keeps extensions in their own schema; a plain Postgres puts them in public.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'extensions') then
    create extension if not exists postgis with schema extensions;
    -- Supabase grants this schema only to its own roles; the app role needs it for PostGIS.
    grant usage on schema extensions to docgen_app;
  else
    create extension if not exists postgis;
  end if;
end
$$;

-- So the app role resolves geography, ST_DWithin etc. wherever the extension lives.
alter role docgen_app set search_path = public, extensions;

create table properties (
  id                     bigint generated always as identity primary key,
  address                text not null,
  metro                  text not null,                -- e.g. 'Chicago, IL'
  bedrooms               smallint not null check (bedrooms between 0 and 6),
  rent                   int not null check (rent > 0),
  in_unit_access         text not null check (in_unit_access in ('Yes', 'No', 'Pending')),
  -- Demo data stays current: a listing is available on current_date + this many days
  -- (zero or negative = available now).
  available_offset_days  smallint not null,
  -- geography, not geometry: distances come back in meters on the real globe.
  location               geography(Point, 4326) not null
);

-- The spatial index that makes ST_DWithin, && (bounding box) and <-> (nearest) fast.
create index properties_location_gix on properties using gist (location);

grant select, insert, update, delete on properties to docgen_app;

alter table properties enable row level security;
create policy docgen_app_all on properties for all to docgen_app using (true) with check (true);

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on properties from anon, authenticated;
  end if;
end
$$;
