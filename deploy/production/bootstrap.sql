-- Run once with psql as administrator in a NEW dedicated database.
-- Provision passwords separately. Never put passwords in this file.
\set ON_ERROR_STOP on
begin;
create role ferrulatch_migrator login;
create role ferrulatch_runtime login;
create role ferrulatch_rotator login;
create role ferrulatch_maintenance nologin;
create role ferrulatch_worker login;
create role ferrulatch_admin login;
grant connect on database :"DBNAME" to ferrulatch_admin;
alter role ferrulatch_admin in database :"DBNAME" set search_path = pg_catalog;
alter role ferrulatch_admin in database :"DBNAME" set lock_timeout = '2s';
alter role ferrulatch_admin in database :"DBNAME" set statement_timeout = '5s';
alter role ferrulatch_admin in database :"DBNAME" set idle_in_transaction_session_timeout = '10s';
create role ferrulatch_operator login;
grant connect on database :"DBNAME" to ferrulatch_operator;
alter role ferrulatch_operator in database :"DBNAME" set search_path = pg_catalog;
alter role ferrulatch_operator in database :"DBNAME" set lock_timeout = '5s';
alter role ferrulatch_operator in database :"DBNAME" set statement_timeout = '15s';
revoke all on database :"DBNAME" from public;
revoke all on schema public from public;
grant connect, create on database :"DBNAME" to ferrulatch_migrator;
grant usage, create on schema public to ferrulatch_migrator;
grant connect on database :"DBNAME" to ferrulatch_runtime, ferrulatch_rotator, ferrulatch_worker;
alter role ferrulatch_worker in database :"DBNAME" set search_path = pg_catalog;
alter role ferrulatch_worker in database :"DBNAME" set statement_timeout = '5s';
alter role ferrulatch_rotator in database :"DBNAME" set search_path = pg_catalog;
alter role ferrulatch_rotator in database :"DBNAME" set lock_timeout = '5s';
alter role ferrulatch_rotator in database :"DBNAME" set idle_in_transaction_session_timeout = '30s';
alter role ferrulatch_runtime in database :"DBNAME" set search_path = pg_catalog;
alter role ferrulatch_runtime in database :"DBNAME" set statement_timeout = '4s';
alter role ferrulatch_runtime in database :"DBNAME" set lock_timeout = '2s';
alter role ferrulatch_runtime in database :"DBNAME" set idle_in_transaction_session_timeout = '10s';
commit;
