-- Upgrade the previously reserved, non-login mail role as administrator.
\set ON_ERROR_STOP on
begin;
alter role ferrulatch_worker login;
grant connect on database :"DBNAME" to ferrulatch_worker;
alter role ferrulatch_worker in database :"DBNAME" set search_path = pg_catalog;
alter role ferrulatch_worker in database :"DBNAME" set statement_timeout = '5s';
commit;
