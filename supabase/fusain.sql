-- Fusain : tables et règles d'accès.
-- À exécuter à la main dans l'éditeur SQL du projet Supabase existant (jamais de nouveau projet sans l'accord de Jérôme).
-- Ré-exécutable sans erreur : tables « if not exists », règles supprimées puis recréées, bucket « on conflict do nothing ».
-- Tables préfixées par le nom de l'app : fusain_.

create table if not exists public.fusain_projects (
  id         uuid primary key,
  owner      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title      text not null default '',
  data       jsonb not null,                       -- description du projet : pages, cases, calques (sans pixels), bulles
  deleted    boolean not null default false,       -- corbeille
  updated_at timestamptz not null default now()
);

create index if not exists fusain_projects_owner_idx on public.fusain_projects (owner, updated_at desc);

alter table public.fusain_projects enable row level security;

drop policy if exists "fusain_projects : lecture par le propriétaire" on public.fusain_projects;
create policy "fusain_projects : lecture par le propriétaire" on public.fusain_projects
  for select to authenticated using (owner = auth.uid());
drop policy if exists "fusain_projects : ajout par le propriétaire" on public.fusain_projects;
create policy "fusain_projects : ajout par le propriétaire" on public.fusain_projects
  for insert to authenticated with check (owner = auth.uid());
drop policy if exists "fusain_projects : mise à jour par le propriétaire" on public.fusain_projects;
create policy "fusain_projects : mise à jour par le propriétaire" on public.fusain_projects
  for update to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
drop policy if exists "fusain_projects : suppression par le propriétaire" on public.fusain_projects;
create policy "fusain_projects : suppression par le propriétaire" on public.fusain_projects
  for delete to authenticated using (owner = auth.uid());

-- Bibliothèque personnelle partagée entre projets et appareils (pinceaux, gommes, réglages de trame, modèles de bulles).
-- Une ligne par utilisateur ; `data` porte un schemaVersion. Ajoutée en v1.32.0 : ce bloc peut être exécuté seul, et ré-exécuté sans erreur.
create table if not exists public.fusain_library (
  owner      uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.fusain_library enable row level security;

drop policy if exists "fusain_library : lecture par le propriétaire" on public.fusain_library;
create policy "fusain_library : lecture par le propriétaire" on public.fusain_library
  for select to authenticated using (owner = auth.uid());
drop policy if exists "fusain_library : ajout par le propriétaire" on public.fusain_library;
create policy "fusain_library : ajout par le propriétaire" on public.fusain_library
  for insert to authenticated with check (owner = auth.uid());
drop policy if exists "fusain_library : mise à jour par le propriétaire" on public.fusain_library;
create policy "fusain_library : mise à jour par le propriétaire" on public.fusain_library
  for update to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
drop policy if exists "fusain_library : suppression par le propriétaire" on public.fusain_library;
create policy "fusain_library : suppression par le propriétaire" on public.fusain_library
  for delete to authenticated using (owner = auth.uid());

-- Scénarios : une ligne par histoire, sans lien obligatoire avec un dessin. Ajoutée en v1.67.0 : bloc ré-exécutable sans erreur.
create table if not exists public.fusain_scripts (
  id         uuid primary key,
  owner      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title      text not null default '',
  data       jsonb not null,                       -- l'histoire (js/script-store.js), avec son schemaVersion
  deleted    boolean not null default false,       -- corbeille
  updated_at timestamptz not null default now()
);

create index if not exists fusain_scripts_owner_idx on public.fusain_scripts (owner, updated_at desc);

alter table public.fusain_scripts enable row level security;

drop policy if exists "fusain_scripts : lecture par le propriétaire" on public.fusain_scripts;
create policy "fusain_scripts : lecture par le propriétaire" on public.fusain_scripts
  for select to authenticated using (owner = (select auth.uid()));
drop policy if exists "fusain_scripts : ajout par le propriétaire" on public.fusain_scripts;
create policy "fusain_scripts : ajout par le propriétaire" on public.fusain_scripts
  for insert to authenticated with check (owner = (select auth.uid()));
drop policy if exists "fusain_scripts : mise à jour par le propriétaire" on public.fusain_scripts;
create policy "fusain_scripts : mise à jour par le propriétaire" on public.fusain_scripts
  for update to authenticated using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
drop policy if exists "fusain_scripts : suppression par le propriétaire" on public.fusain_scripts;
create policy "fusain_scripts : suppression par le propriétaire" on public.fusain_scripts
  for delete to authenticated using (owner = (select auth.uid()));

-- Les calques sont des images PNG dans le bucket privé « fusain » : <uid>/<projet>/<calque>.png
insert into storage.buckets (id, name, public) values ('fusain', 'fusain', false)
  on conflict (id) do nothing;

drop policy if exists "fusain : images lisibles par le propriétaire" on storage.objects;
create policy "fusain : images lisibles par le propriétaire" on storage.objects
  for select to authenticated using (bucket_id = 'fusain' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "fusain : images ajoutées par le propriétaire" on storage.objects;
create policy "fusain : images ajoutées par le propriétaire" on storage.objects
  for insert to authenticated with check (bucket_id = 'fusain' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "fusain : images modifiées par le propriétaire" on storage.objects;
create policy "fusain : images modifiées par le propriétaire" on storage.objects
  for update to authenticated using (bucket_id = 'fusain' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "fusain : images supprimées par le propriétaire" on storage.objects;
create policy "fusain : images supprimées par le propriétaire" on storage.objects
  for delete to authenticated using (bucket_id = 'fusain' and (storage.foldername(name))[1] = auth.uid()::text);
