# TradeFlow Twilio Campaign Registration Copy

Use this note when registering a new A2P 10DLC campaign for TradeFlow LLC after deleting the old Proxy campaign.

## Recommended use case

Use case: `CUSTOMER_CARE`

Reason: the campaign is for estimate delivery, scheduling, customer sign-off, account management, and support messages tied to a specific job or service request.

## Public URLs

- SMS consent page: `https://trademouse.github.io/tradeflow/sms-consent`
- PrivacyPolicyUrl: `https://trademouse.github.io/tradeflow/privacy`
- TermsAndConditionsUrl: `https://trademouse.github.io/tradeflow/campaign-terms`
- Data retention policy: `https://trademouse.github.io/tradeflow/data-retention`

Use only one privacy policy URL in the campaign submission. Do not submit `privacy.html` and `/privacy` as separate policy targets, and do not point the campaign to any other privacy policy page.

## Paste-ready campaign description

TradeFlow LLC sends optional customer care text messages to customers who request job estimates and service work and who separately opt in to SMS. Messages are used for estimate links, scheduling updates, customer sign-off links, reminders, and support replies tied to a specific job or service request. Recipients are customers and property owners using TradeFlow for plumbing, HVAC, electrical, landscaping, and general repair jobs. SMS consent is voluntary and is not required to purchase goods or services, receive an estimate, complete a transaction, or obtain service. Customers who decline texts can still receive estimates and updates by email, phone, or in person.

## Paste-ready message flow

Customers who want optional text updates reach the public SMS consent page at `https://trademouse.github.io/tradeflow/sms-consent` from TradeFlow or another customer-facing link. They enter their name, mobile number, and estimate or job reference, review the linked Privacy Policy at `https://trademouse.github.io/tradeflow/privacy` and Terms and Conditions at `https://trademouse.github.io/tradeflow/campaign-terms`, and check the unchecked consent box. TradeFlow records the consent and only then sends the first job-related SMS for that specific request. Consent is not a condition of purchase, receiving an estimate, completing a transaction, or obtaining service; declining SMS does not block non-SMS delivery of estimates or service updates. Message frequency varies, message and data rates may apply, and the page includes STOP and HELP instructions. TradeFlow does not use SMS keyword opt-in for this campaign.

## CTA / opt-in details

If the Twilio console asks for a call to action, use the public SMS consent page URL above.

Do not add SMS keyword opt-in fields unless you actually support keyword enrollment. For this campaign, leave these blank:

- `opt_in_keywords`
- `opt_in_message`

## Help and opt-out messages

If you manage help and stop replies yourself, use:

- `help_message`: `TradeFlow LLC: Reply HELP for help or email support@tradeflow-llc.com. Reply STOP to opt out.`
- `opt_out_message`: `TradeFlow LLC: You have opted out and will no longer receive text messages from TradeFlow. Reply START to resubscribe.`

If you use Twilio defaults for HELP and STOP, leave those fields blank in the submission.

## Sample messages

- `TradeFlow LLC: Your estimate for [customer name] is ready. Review line items and sign off here: [link]. Reply STOP to opt out.`
- `TradeFlow LLC: Your service appointment for [customer name] is scheduled for [date/time]. Questions? Reply HELP or email support@tradeflow-llc.com. Reply STOP to opt out.`

## Privacy policy language to keep on the public site

Keep the privacy page aligned with the exact non-sharing language Twilio expects:

`We do not share, sell, or otherwise provide your mobile phone number or messaging consent information to any third parties or affiliates for marketing or promotional purposes.`

The same policy should also include:

- what customer data is collected
- how that data is used for messaging
- the message frequency disclosure
- the statement that message and data rates may apply
- the statement that SMS consent is voluntary and not required for purchase, estimate, transaction, or service

## Rejection note: Error 30923

If Twilio rejects with error `30923` ("consent cannot be a required condition for service or transaction completion"):

1. Confirm the live consent, privacy, and campaign-terms pages say SMS is optional and not required for purchase, estimate, transaction, or service.
2. Confirm the campaign `message_flow` paste uses the voluntary language above (do not say the estimate is only sent after SMS consent without also stating non-SMS alternatives).
3. Resubmit with the updated public URLs after GitHub Pages has published the latest `apps/web` content.

## Submission checklist

- Use `CUSTOMER_CARE`, not the old Proxy campaign.
- Set both `PrivacyPolicyUrl` and `TermsAndConditionsUrl` in the campaign registration request.
- Keep the privacy and terms URLs public and accessible.
- Make sure the public consent page shows the unchecked consent box, message frequency disclosure, rates disclosure, STOP/HELP language, and voluntary consent language.
- Keep the first SMS after consent, not before it.
- State clearly that declining SMS still allows estimates and service via email, phone, or in person.
- If a new phone number has never opted in, surface the consent page for optional text enrollment and use non-SMS channels when the customer declines.

## After approval

When the campaign is approved, follow `docs/TWILIO_LIVE_SMS_GO_LIVE.md` to attach the campaign to the production number, confirm backend Twilio readiness, redeploy or retarget consent URLs, and run the live handset smoke (consent → SMS → STOP/HELP) before enabling delivery strict mode.
