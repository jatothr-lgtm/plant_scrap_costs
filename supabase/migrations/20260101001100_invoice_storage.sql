-- Invoice storage: fix the upload policy and accept any file type.
--
-- Bug: inside `exists (select ... from plants pl ...)` the bare column `name`
-- resolved to plants.name ("Kundli"), not storage.objects.name (the file
-- path), so the folder check compared 'KUNDLI' with 'Kundli' and every upload
-- was refused with "new row violates row-level security policy". The path is
-- now qualified as objects.name.
--
-- Proof of payment comes in every shape (phone photo, HEIC, scanned PDF,
-- WhatsApp forward, Excel bill), so the bucket accepts any type up to 25 MB.
-- The file is always kept; reading the amount from it is best-effort and a
-- file that cannot be read goes to the approver unverified, never blocked.

update storage.buckets
   set allowed_mime_types = null,
       file_size_limit    = 26214400
 where id = 'invoices';

drop policy if exists "read invoices of my plants"   on storage.objects;
drop policy if exists "upload invoices to my plants" on storage.objects;

-- path layout: {PLANT_CODE}/{yyyy}/{mm}/{txn_id}-{hash}.{ext}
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
                 and pl.code = (storage.foldername(objects.name))[1])
  )
);

create policy "upload invoices to my plants"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'invoices'
  and (
    is_admin()
    or exists (select 1
               from user_plants up
               join plants pl  on pl.id = up.plant_id
               join profiles p on p.id  = up.user_id
               where up.user_id = auth.uid()
                 and p.status = 'active'
                 and p.role in ('admin','plant_head','data_entry')
                 and pl.code = (storage.foldername(objects.name))[1])
  )
);

-- still no update or delete policy: an uploaded invoice cannot be replaced or removed
