-- Invoice images. Private bucket, scoped on the plant code in the object path.
-- The naive `bucket_id = 'invoices'` policy would expose every plant's invoices
-- to every authenticated user (v1.1 review, defect 2).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('invoices','invoices', false, 10485760,
        array['image/jpeg','image/png','image/webp','image/heic','application/pdf'])
on conflict (id) do nothing;

-- path layout: {PLANT_CODE}/{yyyy}/{mm}/{txn_id}.{ext}
create policy "read invoices of my plants"
on storage.objects for select to authenticated
using (
  bucket_id = 'invoices'
  and (
    is_admin()
    or exists (select 1
               from user_plants up
               join plants pl   on pl.id = up.plant_id
               join profiles p  on p.id  = up.user_id
               where up.user_id = auth.uid()
                 and p.status = 'active'
                 and pl.code = (storage.foldername(name))[1])
  )
);

create policy "upload invoices to my plants"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'invoices'
  and exists (select 1
              from user_plants up
              join plants pl  on pl.id = up.plant_id
              join profiles p on p.id  = up.user_id
              where up.user_id = auth.uid()
                and p.status = 'active'
                and p.role in ('admin','plant_head','data_entry')
                and pl.code = (storage.foldername(name))[1])
);

-- no update or delete policy: an uploaded invoice cannot be replaced or removed
