# Slice C Android QA Report

Date: 2026-05-23
Scope: Revised Slice C Android runtime QA after removing the guided create-job intake. Current Slice C scope is quick draft creation plus full editable review after voice transcription.

## Verdict

Passed after T-200 Android runtime recheck.

The first revised Android runtime run launched successfully and confirmed the quick-draft UI path, but it blocked before delivery metadata because voice processing could lose contact fields and failed send recovery could trap jobs in an approved state. T-200 patched those defects in mobile flow and client recovery logic. The 2026-05-23 Android rerun now confirms the full quick-draft voice/send path reaches visible delivery metadata.

## Runtime Environment

- Backend health passed on `http://127.0.0.1:4180/health`.
- Android target: `emulator-5554` / `tradeflow_api34`.
- Mobile launcher log: `tmp/slicec-revised-android-launch-20260521-124622.out.log`.
- Runtime launch gates passed:
  - local Node/JDK/Android SDK path checks
  - mobile runtime preflight
  - adb server start
  - emulator readiness
  - Expo API reachability
  - package-service readiness
  - Expo Go present
  - Expo launched on port `8093`

## Evidence Captured

Primary evidence files:

- `tmp/slicec_revised_01_jobs_current.png` / `.xml` - current Jobs screen after hard reload; no guided intake screen.
- `tmp/slicec_revised_02_quick_draft_detail.png` / `.xml` - `Create Job` opens a quick draft `Work Order` detail screen directly.
- `tmp/slicec_revised_03_editable_middle.png` / `.xml` - editable trade/labor/summary/follow-up fields.
- `tmp/slicec_revised_04_estimate_message.png` / `.xml` - editable estimate items, customer message, and voice controls.
- `tmp/slicec_revised_05_voice_permission_or_recording.png` / `.xml` - voice recording entered active recording state. No mic permission prompt appeared because permission was already granted in the emulator.
- `tmp/slicec_revised_06_voice_processed_or_error.png` / `.xml` - voice processing updated generated follow-up, estimate item, and customer message fields.
- `tmp/slicec_revised_09_top_after_voice.png` / `.xml` - post-voice status shows `Ready to Send` and editable customer details remain visible.
- `tmp/slicec_revised_10_customer_name_edited.png` / `.xml` - customer placeholder was edited after voice processing.
- `tmp/slicec_revised_11_bottom_save_send.png` / `.xml` - `Save Changes` and `Send Estimate` controls visible after post-voice editing.
- `tmp/slicec_revised_13_after_send.png` / `.xml` - send blocked with `Some required details are missing. Review and try again.`
- `tmp/slicec_revised_16_required_fields_filled_correctly.png` / `.xml` - required phone/location fields can be edited in the UI.
- `tmp/slicec_revised_18_saved_required_fields.png` / `.xml` - failed-send recovery path hit `409 Invalid status transition: approved -> ready_for_review`.
- `tmp/slicec_revised_20_fresh_quick_draft_detail.png` / `.xml` - second fresh quick draft confirmed direct quick-draft creation.
- `tmp/slicec_revised_21_fresh_required_fields_filled.png` / `.xml` - second fresh job had name/phone/location filled before voice.
- `tmp/slicec_revised_23_fresh_voice_processed.png` / `.xml` - second fresh job processed voice and enabled send.
- `tmp/slicec_revised_24_fresh_sent_result.png` / `.xml` - send still blocked for missing required details after voice.
- `tmp/slicec_revised_25_after_voice_required_fields_top.png` / `.xml` - after voice, the job summary/estimate fields changed, while contact data was not available for delivery.
- `tmp/slicec_revised_27_jobs_after_blocked_flow.png` / `.xml` - Jobs screen shows blocked jobs remaining `Ready to Send`/approved without successful delivery metadata.

Discarded evidence:

- `tmp/slicec_revised_01_initial.xml` showed stale guided-intake UI before Expo Go was force-stopped and reopened against the current Metro bundle. Do not use it as current-state evidence.
- `tmp/slicec_revised_01_initial.png` is zero bytes because the first screenshot capture used an invalid PowerShell byte pipeline. Later screenshot captures use `adb shell screencap` + `adb pull` and are valid.

## Passes

1. Android runtime launcher succeeded.
2. `Create Job` opens immediate quick draft detail, not guided intake.
3. Work order detail remains editable after quick draft creation.
4. Voice recording starts and stops in the emulator.
5. Voice processing updates generated summary/follow-up/estimate/message fields.
6. Post-voice customer fields remain editable in the UI.
7. Save control is present and usable while the job is still in a valid editable state.

## Blockers Found

### B-001 - Voice Processing Drops Required Contact Data

Observed behavior:

- A fresh quick draft was filled with:
  - customer name: `QA_Success_Customer`
  - phone: `5558675309`
  - location: `202_Main_St`
- After voice processing, `Send Estimate` became enabled, but send failed with:
  - `Some required details are missing. Review and try again.`
  - Metro warning: `Job approved, but no customer phone/email is available for send delivery.`
- Backend state confirmed the latest fresh job `mobile-draft-20260521200009-f6786206` was `approved` with blank `customer.phone` and blank `customer.address` after voice/send failure.

Impact:

- Contractors can fill required customer details, process voice, and still be unable to send because the processed job state loses the contact fields needed for delivery.

Required fix:

- Ensure `processCapturedJob` / backend voice processing preserves existing customer name, phone, address, and delivery contact fields unless the provider explicitly returns replacements.
- Add regression coverage that starts from a draft with contact details, runs voice processing, and asserts customer contact fields survive.

### B-002 - Failed Delivery Leaves Job in Approved State That Rejects Recovery Edits

Observed behavior:

- After send failed for missing phone/email, the app attempted to recover by editing phone/location and tapping `Save Changes`.
- Save failed with:
  - `409 Invalid status transition: approved -> ready_for_review`

Impact:

- A contractor can get stuck after a failed send and cannot fix contact details from the same screen.

Required fix:

- Preserve the approved job returned from partial send failure and allow contact-only corrections on approved jobs, or route retry directly through send without forcing an invalid status transition.
- Add regression coverage for approve succeeds/send fails/retry after contact correction.

## Backend State Evidence

Latest relevant backend records during QA:

- `mobile-draft-20260521195210-d604017b`
  - status: `approved`
  - customer: `QA_Runtime_Customer`
  - phone: blank
  - address: blank
  - delivery: null
- `mobile-draft-20260521200009-f6786206`
  - status: `approved`
  - customer: `New Customer`
  - phone: blank
  - address: blank
  - delivery: null


## T-200 Fix Status

Implementation completed on 2026-05-21; Android runtime recheck passed on 2026-05-23.

Automated coverage added/updated:

- `tests/mobile-tradeflow-client.test.js` now verifies approved-job context is retained when local delivery target validation fails and that processed voice jobs preserve customer contact fields.
- `tests/mobile-job-editing.test.js` now verifies approved-but-unsent jobs remain retryable while successfully delivered jobs are not re-sent.

Implementation changes:

- `apps/mobile/src/screens/job-detail-screen.js` passes the current editable work order snapshot into voice processing, so unsaved phone/location/name edits are not lost when recording starts.
- `apps/mobile/App.js` processes the current editable job snapshot when provided instead of relying only on potentially stale selected-job state.
- `apps/mobile/src/api/tradeflow-client.js` attaches the approved backend job to missing-recipient send errors, allowing the UI to switch into approved retry recovery state.
- `apps/mobile/src/jobs/job-editing.js` centralizes send eligibility so approved jobs without successful delivery can be retried, while already-sent jobs remain closed.

Validation completed:

- `C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\node.exe --test tests/mobile-create-job-draft.test.js tests/mobile-delivery-metadata.test.js tests/mobile-job-editing.test.js tests/mobile-tradeflow-client.test.js tests/mobile-ui-error-sanitization.test.js` -> 29/29 pass.
- `C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd run lint` -> pass.
- `C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd run typecheck` -> pass.
- `C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\node.exe --test tests/*.test.js` -> 131/131 pass.

## T-201 Android Runtime Recheck (2026-05-23)

Result: PASS.

Runtime setup:

- Backend health passed on `http://127.0.0.1:4180/health` with durable persistence and configured provider readiness.
- Android target: `emulator-5554` / `tradeflow_api34`.
- Launcher log: `tmp/t201_android_launch_20260523-141542.out.log`.
- Expo launched on port `8094` after `8086` was unavailable.

Accepted evidence files:

- `tmp/t201_20260523_03_wait_ui.png` / `.xml` - Tradeflow Jobs screen loaded with `Create Job` and no guided intake.
- `tmp/t201_20260523_04_after_create_job.png` / `.xml` - `Create Job` opened a direct quick-draft work order.
- `tmp/t201_20260523_11_final_contact_fields_filled.png` / `.xml` - editable contact fields populated with `QA_T201_Final`, `5554242010`, and `202_QA_Main_St`.
- `tmp/t201_20260523_13_voice_section_visible_2.png` / `.xml` - voice/photo controls visible.
- `tmp/t201_20260523_14_after_start_voice.png` / `.xml` - recording state changed to `Stop Recording & Process`.
- `tmp/t201_20260523_15_after_stop_process_poll.png` / `.xml` - voice processing returned editable generated estimate/message content.
- `tmp/t201_20260523_20_after_send_estimate.png` / `.xml` - Android `Job Sent` confirmation shown.
- `tmp/t201_20260523_21_after_send_ok.png` / `.xml` - delivery metadata visible in app: `Status Sent`, `Method Text Message`, `To 5554242010`, `Attempts 1`, and last-attempt timestamp.

Backend state evidence:

- Job ID: `mobile-draft-20260523212440-643ab9d3`.
- Customer: `QA_T201_Final`.
- Phone: `5554242010`.
- Address: `202_QA_Main_St`.
- Status after send: `approved`.
- Delivery: `status=sent`, `channel=sms`, `recipient=5554242010`, `attemptCount=1`, `provider=simulated`, `lastAttemptAt=2026-05-23T21:28:28.981Z`.

Automation-only retries not used as pass evidence:

- `tmp/t201_20260523_07_contact_fields_tab_filled.*` and `tmp/t201_20260523_09_fresh_contact_fields_filled.*` captured ADB input retries where keyboard focus appended text into the wrong field. They are retained only as troubleshooting artifacts.

## QA Conclusion

Revised Android runtime QA is complete as of 2026-05-23. The quick-draft rollback is active, editable post-voice review is available, T-200 fixes preserved contact details through voice processing, and the send path reached visible delivery metadata in the Android UI.

Closed evidence path:

Create Job -> immediate quick draft -> fill contact fields -> voice capture -> review/edit generated fields -> Save Changes -> Send Estimate -> delivery metadata visible.
