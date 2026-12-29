-- Templates: the uploaded .docx plus the tokens found in it.
create table templates (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  file_name   text not null,
  content     bytea not null,
  tokens      jsonb not null default '[]',   -- [{ "name": "ClientName", "kind": "value" | "section" | "inverted" }]
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Mappings: how an input JSON path becomes a template token (a tiny DataMapper).
-- If a template has no mappings, the input JSON is passed to the template as-is.
create table template_mappings (
  id             uuid primary key default gen_random_uuid(),
  template_id    uuid not null references templates(id) on delete cascade,
  source_path    text not null,        -- OmniStudio-style path, e.g. Enrollment:Account:Name or Items|1:Name
  token          text not null,        -- output key, e.g. ClientName
  format         text,                 -- String | Boolean | Integer | Currency | Date(MM/dd/yyyy)
  value_map      jsonb,                -- e.g. {"Active": "true", "Closed": "false"}
  default_value  text,
  sequence       int not null default 0,
  unique (template_id, token)
);

create type generation_status as enum ('queued', 'processing', 'succeeded', 'failed');

-- Generations double as the job queue: the worker claims rows with FOR UPDATE SKIP LOCKED.
create table generations (
  id             uuid primary key default gen_random_uuid(),
  template_id    uuid not null references templates(id) on delete cascade,
  status         generation_status not null default 'queued',
  output_format  text not null check (output_format in ('docx', 'pdf')),
  input          jsonb not null,
  attempts       int not null default 0,
  max_attempts   int not null default 3,
  run_after      timestamptz not null default now(),
  locked_at      timestamptz,
  locked_by      text,
  error          text,
  output         bytea,
  output_mime    text,
  duration_ms    int,
  created_at     timestamptz not null default now(),
  started_at     timestamptz,
  completed_at   timestamptz
);

create index generations_queued_idx on generations (run_after) where status = 'queued';
create index generations_processing_idx on generations (locked_at) where status = 'processing';
create index generations_template_idx on generations (template_id, created_at desc);

-- Wake idle workers immediately instead of waiting for their next poll.
create function notify_generation_queued() returns trigger
language plpgsql as $$
begin
  perform pg_notify('generation_queued', new.id::text);
  return new;
end;
$$;

create trigger generations_notify
  after insert on generations
  for each row execute function notify_generation_queued();
