-- Run once as administrator for an existing installation before grants.sql.
\set ON_ERROR_STOP on
begin;
create role authrook_admin login;
grant connect on database :"DBNAME" to authrook_admin;
alter role authrook_admin in database :"DBNAME" set search_path = pg_catalog;
alter role authrook_admin in database :"DBNAME" set lock_timeout = '2s';
alter role authrook_admin in database :"DBNAME" set statement_timeout = '5s';
alter role authrook_admin in database :"DBNAME" set idle_in_transaction_session_timeout = '10s';
commit;
