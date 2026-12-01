create function public.aiui_prepare_account_deletion(p_user_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
    perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 71297));
    update auth.users
        set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"aiui_deleting":true}'::jsonb
        where id = p_user_id;
end;
$$;

create function public.aiui_can_write_avatar()
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
    owner_id uuid := auth.uid();
begin
    if owner_id is null then
        return false;
    end if;
    -- An in-flight avatar write can finish before deletion starts. Later writes
    -- must observe the marker even if their access token has not expired.
    perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 71297));
    return exists (
        select 1 from auth.users where id = owner_id
            and raw_app_meta_data -> 'aiui_deleting' is distinct from 'true'::jsonb
    );
end;
$$;

revoke all on function public.aiui_prepare_account_deletion(uuid) from public, anon, authenticated;
grant execute on function public.aiui_prepare_account_deletion(uuid) to service_role;
revoke all on function public.aiui_can_write_avatar() from public, anon, authenticated;
grant execute on function public.aiui_can_write_avatar() to authenticated;

alter policy aiui_avatar_insert_own on storage.objects
    with check (bucket_id = 'aiui-avatars' and name = (select auth.uid())::text || '/avatar.jpg'
        and (select public.aiui_can_write_avatar()));

alter policy aiui_avatar_update_own on storage.objects
    with check (bucket_id = 'aiui-avatars' and name = (select auth.uid())::text || '/avatar.jpg'
        and (select public.aiui_can_write_avatar()));
