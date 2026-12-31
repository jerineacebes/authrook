-- Upgrade the previously reserved, non-login mail role as administrator.
\set ON_ERROR_STOP on
begin;
alter role authrook_worker login;
grant connect on database :"DBNAME" to authrook_worker;
alter role authrook_worker in database :"DBNAME" set search_path = pg_catalog;
alter role authrook_worker in database :"DBNAME" set statement_timeout = '5s';
commit;
