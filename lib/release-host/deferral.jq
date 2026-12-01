# The record of a release that a pre-deploy task with `failureMode = "defer"` holds back, and
# whether the task's `deferDeadlineSec` has passed.
#
# `since` is when the host first deferred a pending release. A newer pending release keeps it, so a
# stream of releases can't push the deadline out. The update script removes the record once the
# tasks let a release through, even if it then fails to activate, and when no release waits any
# more. The next deferral starts the clock again, so a broken release doesn't restart a busy service
# on every retry.
#
# Input: the previous record, or null. Arguments: $revision, $task, $output, $now (Unix seconds),
# $deadline (seconds, or null for no deadline).
((try (.since | fromdate) catch null) // $now) as $since
| {
    schemaVersion: 1,
    revision: $revision,
    task: $task,
    output: $output,
    since: ($since | todate),
    deadlineReached: ($deadline != null and $now - $since >= $deadline)
  }
