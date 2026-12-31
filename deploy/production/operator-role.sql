-- Run once as administrator on an existing installation before grants.sql.
\set ON_ERROR_STOP on
begin;
create role authrook_operator login;
grant connect on database :"DBNAME" to authrook_operator;
alter role authrook_operator in database :"DBNAME" set search_path = pg_catalog;
alter role authrook_operator in database :"DBNAME" set lock_timeout = '5s';
alter role authrook_operator in database :"DBNAME" set statement_timeout = '15s';
commit;
