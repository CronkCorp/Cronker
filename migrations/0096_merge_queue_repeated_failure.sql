-- Merge Queue (CRONK-192): a head that fails the same way on several passes in a row leaves the queue for its
-- Assignee. `failure_code` and `failure_message` hold the last failure no rule of the queue handles, such as GitHub
-- still working out mergeability or a commit Cronk hasn't heard of; `failure_count` counts the passes in a row it came
-- back the same, reset by any other failure or any progress.
alter table merge_queue add column failure_code text;
alter table merge_queue add column failure_message text;
alter table merge_queue add column failure_count integer not null default 0;
