-- Run once as administrator for an existing installation before grants.sql.
\set ON_ERROR_STOP on
begin;
create role ferrulatch_admin login;
grant connect on database :"DBNAME" to ferrulatch_admin;
alter role ferrulatch_admin in database :"DBNAME" set search_path = pg_catalog;
alter role ferrulatch_admin in database :"DBNAME" set lock_timeout = '2s';
alter role ferrulatch_admin in database :"DBNAME" set statement_timeout = '5s';
alter role ferrulatch_admin in database :"DBNAME" set idle_in_transaction_session_timeout = '10s';
commit;
