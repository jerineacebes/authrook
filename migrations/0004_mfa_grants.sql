-- Do not reuse seeds previously disclosed by password-only login.
delete from auth.factors where not confirmed;
alter table auth.factors add constraint confirmed_factors_only check (confirmed);

-- One pending operation per account. Replacement ends on session revocation.
create table auth.mfa_grants (
    user_id uuid primary key references auth.users on delete cascade,
    digest text unique not null,
    purpose text not null check (purpose in ('enroll','replace')),
    session_token text references auth.sessions(token) on delete cascade,
    sealed bytea not null,
    key_id integer not null references auth.factor_key_checks,
    expires timestamptz not null default clock_timestamp()+interval '10 minutes',
    check ((purpose='replace') = (session_token is not null))
);
create index mfa_grants_expiry on auth.mfa_grants(expires);
create index mfa_grants_session on auth.mfa_grants(session_token) where session_token is not null;

-- Notifications have no redemption capability. They survive link consumption.
alter table auth.mail_outbox
    drop constraint mail_outbox_kind_check,
    drop constraint mail_outbox_check1,
    add constraint mail_outbox_kind_check check (kind in ('signup','reset','security')),
    add constraint mail_outbox_payload check (
        (outcome is null and sealed is not null and ((kind='security') = (link_digest is null)))
        or (outcome is not null and sealed is null and link_digest is null and lease is null)
    );
