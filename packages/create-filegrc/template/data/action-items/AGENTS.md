# Action Item Instructions

Create an Action Item only when follow-up needs its own assignee, deadline, and completion proof. Keep simpler remediation on the Finding or other source record. Set `sourceResourceId` to the record that created the work; FileGRC derives the backlink and adds every open Action Item to Work Queue. Keep the assignee, due date or policy window, blockers, completion records, and evidence explicit.

For an event-generated action, do not weaken or extend its policy deadline by hand. Create the requested completion resource and close the action atomically:

```sh
npx filegrc complete-action ACTION_ITEM_ID completion-mutation.json --completed-on YYYY-MM-DD --expected-revision REVISION
```

Read `REVISION` from `npx filegrc get ACTION_ITEM_ID --mutation`. FileGRC rejects the wrong completion type. Mark ordinary Action Items `done` only after the work occurred, set `completedOn`, and link the completion record or evidence. Use `blocked` while a named dependency prevents work, and link that dependency with `blockingResourceIds`.

To record a Program readiness preparation gap as known, keep the Action Item open with a current assignee and a due date, and list the check IDs from `npx filegrc program-readiness --json` in `knownGapCheckIds`. Those checks then stop blocking the Control collection review and content activation. Close the Action Item only after the real work is done; the checks then need their normal proof.
