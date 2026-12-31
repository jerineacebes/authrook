-- Invalidate password proofs computed outside the login transaction.
alter table auth.users add column auth_epoch bigint not null default 0;

-- Keep security history without retaining the deleted account identifier.
alter table auth.events
    drop constraint events_user_id_fkey,
    add foreign key (user_id) references auth.users on delete set null,
    add column operator_login name;
create index events_user on auth.events(user_id);
create index recovery_codes_user on auth.recovery_codes(user_id);

-- Old encrypted notices have no recipient index and expire within 24 hours.
-- New notices can be cancelled on deletion even while leased for delivery.
alter table auth.mail_outbox
    add column recipient_id uuid references auth.users on delete cascade,
    add constraint pending_notice_owner check (
        recipient_id is null or (kind='security' and outcome is null)
    );
create index pending_notice_user on auth.mail_outbox(recipient_id) where recipient_id is not null;

-- Only the operator gets EXECUTE. No table access or caller-supplied audit text.
-- Return the event number, zero for unchanged state, NULL for unknown UUID.
create function auth.manage_account(target uuid, operation text) returns bigint
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
    address text;
    disabled boolean;
    receipt bigint;
begin
    if current_setting('transaction_isolation') <> 'read committed' then
        raise exception 'Account operations require read committed isolation';
    end if;
    if operation is null or operation not in
        ('disable-user','reactivate-user','revoke-sessions','revoke-credentials','delete-user') then
        raise exception 'Unknown account operation';
    end if;

    select email into address from auth.users where id=target;
    if not found then return null; end if;

    -- Match issue_link's advisory lock, then serialize with login, redemption,
    -- MFA and other account changes. Recheck the exact identity after waiting.
    perform pg_advisory_xact_lock(647523,hashtext(address));
    select disabled_at is not null into disabled from auth.users
        where id=target and email=address for update;
    if not found then return null; end if;
    if (operation='disable-user' and disabled) or
       (operation='reactivate-user' and not disabled) then
        return 0;
    end if;

    delete from auth.mfa_grants where user_id=target;
    delete from auth.sessions where user_id=target;
    delete from auth.links where email=address;

    if operation in ('revoke-credentials','delete-user') then
        delete from auth.passwords where user_id=target;
        delete from auth.recovery_codes where user_id=target;
    end if;

    insert into auth.events(user_id,event,operator_login,created_at)
        values(target,operation,session_user,clock_timestamp()) returning id into receipt;

    if operation='delete-user' then
        delete from auth.factors where user_id=target;
        delete from auth.identities where user_id=target;
        delete from auth.users where id=target;
    else
        -- Never remove a confirmed factor as a side effect of revocation.
        update auth.users set auth_epoch=auth_epoch+1,
            disabled_at=case operation
                when 'disable-user' then clock_timestamp()
                when 'reactivate-user' then null
                else disabled_at end
            where id=target;
    end if;
    return receipt;
end;
$$;
revoke all on function auth.manage_account(uuid,text) from public;
