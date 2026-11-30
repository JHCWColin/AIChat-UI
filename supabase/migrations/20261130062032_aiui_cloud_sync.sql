create sequence public.aiui_cloud_revision;

create table public.aiui_cloud_records (
    user_id uuid not null references auth.users(id) on delete cascade,
    record_key text not null check (
        length(record_key) between 3 and 512
        and split_part(record_key, ':', 1) in ('chat', 'image', 'voice', 'tool', 'memory')
        and split_part(record_key, ':', 2) <> ''
    ),
    revision bigint not null unique,
    hash text check (hash ~ '^[a-f0-9]{64}$'),
    parts integer not null,
    primary key (user_id, record_key),
    check ((hash is null and parts = 0) or (hash is not null and parts between 1 and 2048))
);

create index aiui_cloud_records_changes on public.aiui_cloud_records (user_id, revision);
create index aiui_cloud_records_hash on public.aiui_cloud_records (user_id, hash);

create table public.aiui_cloud_chunks (
    user_id uuid not null references auth.users(id) on delete cascade,
    hash text not null check (hash ~ '^[a-f0-9]{64}$'),
    part integer not null check (part between 0 and 2047),
    data text not null check (octet_length(data) between 1 and 524288),
    touched_at timestamptz not null default now(),
    primary key (user_id, hash, part)
);

alter table public.aiui_cloud_records enable row level security;
alter table public.aiui_cloud_chunks enable row level security;
revoke all on table public.aiui_cloud_records, public.aiui_cloud_chunks from public, anon, authenticated;
revoke all on sequence public.aiui_cloud_revision from public, anon, authenticated;
grant select on table public.aiui_cloud_records, public.aiui_cloud_chunks to authenticated;

create policy aiui_cloud_read_own_records on public.aiui_cloud_records
    for select to authenticated using (user_id = (select auth.uid()));
create policy aiui_cloud_read_own_chunks on public.aiui_cloud_chunks
    for select to authenticated using (user_id = (select auth.uid()));

create function public.aiui_stage_cloud_chunks(p_hash text, p_first integer, p_data text[])
returns void
language plpgsql security definer set search_path = ''
as $$
declare
    owner_id uuid := auth.uid();
begin
    if owner_id is null then
        raise exception 'Authentication required' using errcode = '42501';
    end if;
    if p_hash is null or p_first is null or p_data is null or cardinality(p_data) not between 1 and 4 then
        raise exception 'Invalid record chunks' using errcode = '22023';
    end if;
    insert into public.aiui_cloud_chunks as stored (user_id, hash, part, data)
    select owner_id, p_hash, p_first + item.position - 1, item.data
    from unnest(p_data) with ordinality as item(data, position)
    on conflict (user_id, hash, part) do update set touched_at = now()
    where stored.touched_at < now() - interval '1 hour';
end;
$$;

create function public.aiui_apply_cloud_changes(p_after bigint, p_changes jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
    owner_id uuid := auth.uid();
    item record;
    current_revision bigint;
    changed jsonb;
begin
    if owner_id is null then
        raise exception 'Authentication required' using errcode = '42501';
    end if;
    if p_changes is null or jsonb_typeof(p_changes) <> 'array' or jsonb_array_length(p_changes) not between 1 and 5000 then
        raise exception 'Invalid cloud changes' using errcode = '22023';
    end if;

    -- All committed revisions for one account become visible in sequence order.
    perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 71296));
    if p_after is distinct from (
        select coalesce(max(revision), 0) from public.aiui_cloud_records where user_id = owner_id
    ) then
        return null;
    end if;

    for item in select * from jsonb_to_recordset(p_changes)
        as change(record_key text, expected bigint, hash text, parts integer)
    loop
        select revision into current_revision from public.aiui_cloud_records
        where user_id = owner_id and record_key = item.record_key;
        if item.expected is distinct from coalesce(current_revision, 0) then
            return null;
        end if;
        if item.hash is not null and (
            select count(*) from public.aiui_cloud_chunks
            where user_id = owner_id and hash = item.hash and part < item.parts
        ) <> item.parts then
            raise exception 'Cloud record is missing chunks' using errcode = '22023';
        end if;
    end loop;

    with written as (
        insert into public.aiui_cloud_records as stored (user_id, record_key, revision, hash, parts)
        select owner_id, change.record_key, nextval('public.aiui_cloud_revision'), change.hash, change.parts
        from jsonb_to_recordset(p_changes) as change(record_key text, hash text, parts integer)
        on conflict (user_id, record_key) do update
        set revision = excluded.revision, hash = excluded.hash, parts = excluded.parts
        where (stored.hash, stored.parts) is distinct from (excluded.hash, excluded.parts)
        returning record_key, revision, hash, parts
    )
    select coalesce(jsonb_agg(written), '[]'::jsonb) into changed from written;

    delete from public.aiui_cloud_chunks as old
    where old.user_id = owner_id and old.touched_at < now() - interval '7 days'
        and not exists (select 1 from public.aiui_cloud_records where user_id = owner_id and hash = old.hash);
    return changed;
end;
$$;

revoke all on function public.aiui_stage_cloud_chunks(text, integer, text[]) from public, anon, authenticated;
revoke all on function public.aiui_apply_cloud_changes(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.aiui_stage_cloud_chunks(text, integer, text[]) to authenticated;
grant execute on function public.aiui_apply_cloud_changes(bigint, jsonb) to authenticated;
