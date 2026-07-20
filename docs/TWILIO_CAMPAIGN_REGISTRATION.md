# TradeFlow Twilio Campaign Registration Copy

Use this note when registering a new A2P 10DLC campaign for TradeFlow LLC after deleting the old Proxy campaign.

## Recommended use case

Use case: `CUSTOMER_CARE`

Reason: the campaign is for estimate delivery, scheduling, customer sign-off, account management, and support messages tied to a specific job or service request.

## Public URLs

- SMS consent page: `https://trademouse.github.io/tradeflow/sms-consent`
- Privacy policy: `https://trademouse.github.io/tradeflow/privacy`
- Terms and conditions: `https://trademouse.github.io/tradeflow/campaign-terms`
- Data retention policy: `https://trademouse.github.io/tradeflow/data-retention`

## Paste-ready campaign description

TradeFlow LLC sends customer care text messages to customers who request or approve job estimates and service work. Messages are used for estimate links, scheduling updates, customer sign-off links, reminders, and support replies tied to a specific job or service request. Recipients are customers and property owners using TradeFlow for plumbing, HVAC, electrical, landscaping, and general repair jobs.

## Paste-ready message flow

Customers reach the public SMS consent page at `https://trademouse.github.io/tradeflow/sms-consent` from TradeFlow or another customer-facing link. They enter their name, mobile number, and estimate or job reference, review the linked Privacy Policy and Terms and Conditions, and check the consent box. TradeFlow records the consent and only then sends the first estimate or service-related SMS for that specific request. Message frequency varies, message and data rates may apply, and the page includes STOP and HELP instructions. TradeFlow does not use SMS keyword opt-in for this campaign.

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

## Submission checklist

- Use `CUSTOMER_CARE`, not the old Proxy campaign.
- Keep the privacy and terms URLs public and accessible.
- Make sure the public consent page shows the unchecked consent box, message frequency disclosure, rates disclosure, and STOP/HELP language.
- Keep the first SMS after consent, not before it.
- If a new phone number has never opted in, surface the consent page in the app or another customer-facing channel and queue the estimate only after consent is recorded.
