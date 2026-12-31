-- Portable schema for FerruLatch. No application roles or profile data.
create schema auth;
revoke all on schema auth from public;
create table auth.users(
 id uuid primary key default gen_random_uuid(),
 email text not null unique check(email=lower(btrim(email))),
 verified_at timestamptz, disabled_at timestamptz,
 created_at timestamptz not null default now()
);
create table auth.identities(
 provider text not null, subject text not null,
 user_id uuid not null references auth.users,
 primary key(provider, subject)
);
create index on auth.identities(user_id);
create table auth.passwords(
 user_id uuid primary key references auth.users,
 phc text not null, changed_at timestamptz not null default now()
);
create table auth.sessions(
 token text primary key, user_id uuid not null references auth.users,
 expires timestamptz not null, id uuid unique not null default gen_random_uuid(),
 created_at timestamptz not null default now(), mfa boolean not null default false
);
create index on auth.sessions(user_id);
create table auth.links(
 digest text primary key, email text not null, purpose text not null check(purpose in ('signup','reset')),
 expires timestamptz not null default now()+interval '15 minutes'
);
create index on auth.links(email);
create table auth.factors(
 user_id uuid primary key references auth.users,
 sealed bytea not null, last_step bigint not null, confirmed boolean not null default false
);
create table auth.recovery_codes(
 user_id uuid not null references auth.users, digest text primary key
);
create table auth.limits(bucket text primary key, attempts integer not null, expires timestamptz not null);
create table auth.events(
 id bigint generated always as identity primary key, user_id uuid references auth.users,
 event text not null, created_at timestamptz not null default now()
);
