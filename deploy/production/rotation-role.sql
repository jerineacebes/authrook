-- Run once as administrator on an existing PR 3 installation.
\set ON_ERROR_STOP on
begin;
create role authrook_rotator login;
grant connect on database :"DBNAME" to authrook_rotator;
alter role authrook_rotator in database :"DBNAME" set search_path = pg_catalog;
alter role authrook_rotator in database :"DBNAME" set lock_timeout = '5s';
alter role authrook_rotator in database :"DBNAME" set idle_in_transaction_session_timeout = '30s';
commit;
