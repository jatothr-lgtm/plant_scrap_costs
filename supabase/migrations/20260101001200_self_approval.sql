-- Admins and Plant Heads may approve entries they entered themselves.
-- Only those two roles can approve at all (enforce_approver_authority), so
-- dropping the creator check changes nothing for operators: they still need a
-- Plant Head or Admin to approve every entry, including their own.
alter table transactions drop constraint if exists approver_not_creator;
