-- The original writer omitted a column list. Keep its trailing default until
-- all single-key binaries are retired. Existing ciphertext is unchanged.
alter table auth.factors add column key_id integer not null default 1 check (key_id > 0);
create index factors_key_user on auth.factors(key_id,user_id);

-- Only encrypted check records and non-secret key IDs belong in PostgreSQL.
create table auth.factor_key_checks(
    key_id integer primary key check (key_id > 0),
    sealed bytea not null
);
create table auth.factor_writer(
    singleton boolean primary key default true check (singleton),
    key_id integer not null check (key_id > 0)
);
insert into auth.factor_writer(key_id) values(1);
