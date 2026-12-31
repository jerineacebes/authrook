-- Only the encrypted envelope contains the recipient and raw link token.
create table auth.mail_outbox (
    id uuid primary key,
    kind text not null check (kind in ('signup','reset')),
    link_digest text unique references auth.links(digest) on delete cascade,
    key_id text not null,
    sealed bytea,
    created_at timestamptz not null default now(),
    expires timestamptz not null,
    attempts integer not null default 0 check (attempts >= 0),
    next_attempt timestamptz not null default now(),
    lease uuid,
    lease_until timestamptz,
    outcome text check (outcome in ('accepted','permanent','expired','exhausted','invalid','cancelled')),
    check ((lease is null) = (lease_until is null)),
    check ((outcome is null and sealed is not null and link_digest is not null)
        or (outcome is not null and sealed is null and link_digest is null and lease is null))
);
create index mail_due on auth.mail_outbox(next_attempt,id) where outcome is null;
create index mail_retention on auth.mail_outbox(created_at) where outcome is not null;

-- Expose eligibility without granting the SMTP worker account or link-table access.
create view auth.deliverable_links as
    select l.digest, l.purpose from auth.links l
    where l.expires > statement_timestamp() + interval '30 seconds'
    and ((l.purpose='signup' and not exists(select from auth.users u where u.email=l.email))
      or (l.purpose='reset' and exists(select from auth.users u
          where u.email=l.email and u.disabled_at is null)));
