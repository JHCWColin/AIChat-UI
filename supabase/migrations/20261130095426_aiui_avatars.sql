insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('aiui-avatars', 'aiui-avatars', false, 131072, array['image/jpeg']);

create policy aiui_avatar_read_own on storage.objects
    for select to authenticated
    using (bucket_id = 'aiui-avatars' and name = (select auth.uid())::text || '/avatar.jpg');

create policy aiui_avatar_insert_own on storage.objects
    for insert to authenticated
    with check (bucket_id = 'aiui-avatars' and name = (select auth.uid())::text || '/avatar.jpg');

create policy aiui_avatar_update_own on storage.objects
    for update to authenticated
    using (bucket_id = 'aiui-avatars' and name = (select auth.uid())::text || '/avatar.jpg')
    with check (bucket_id = 'aiui-avatars' and name = (select auth.uid())::text || '/avatar.jpg');
