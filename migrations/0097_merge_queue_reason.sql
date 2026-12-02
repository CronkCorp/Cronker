-- Why a queued head isn't merging (CRONK-193): set each time the queue pass leaves it waiting, such as while GitHub
-- works out whether it can be merged or a check still runs on its head commit. `reason_sha` is the head commit the
-- reason is about, so a new head commit hides it; null for a reason that holds whatever the commit.
alter table merge_queue add column reason text;
alter table merge_queue add column reason_sha text;
