# Cashfree dashboard Payment Link reconciliation

This feature allows an administrator to attach a Cashfree Payment Link created in the Cashfree dashboard to an existing BFS CSC Agent Application or customer Lead. The server fetches the current link state and successful underlying orders from Cashfree; the browser never receives Cashfree API credentials.

## Configure the Cashfree webhook

Configure this separately in each Cashfree environment you use:

1. Sign in to the Cashfree Merchant Dashboard.
2. Open **Payment Gateway → Developers → Webhooks**.
3. Add the HTTPS URL:

   `https://bharatfinance.capital/.netlify/functions/cashfree-payment-link-webhook`

4. Subscribe to **PAYMENT_LINK_EVENT**.
5. Save the webhook and send a Cashfree test event if the dashboard offers that option.

The existing website-created PG order webhook remains:

`https://bharatfinance.capital/.netlify/functions/cashfree-webhook`

These are two different event families and both URLs should remain configured. Configure the webhook against the same Cashfree environment as the deployed Netlify function credentials. Sandbox and Production are separate Cashfree environments.

## Attach a dashboard-created link

1. First create the person’s BFS record:
   - For a CSC partner who has registered and verified their email, use the existing **CSC Agent Application**.
   - For an ordinary customer lead, create the existing **Customer Lead** record.
2. In Cashfree, create a **unique, one-time** Payment Link for that person. Enter their correct phone number and, when available, email address. Do not reuse one link for multiple people.
3. For CSC registration, disable partial payments and set the link amount to at least the expected registration fee.
4. Copy the merchant **Link ID** (not only the public payment URL).
5. In BFS, open **Admin → Payment Management → Add an external Cashfree payment link**.
6. Choose the target record type, enter its BFS record ID and Cashfree Link ID, confirm the unique-link check and select **Verify & attach link**.

The server immediately fetches the link and reconciles any payment already received. Once attached, Cashfree's `PAYMENT_LINK_EVENT` webhook updates its status as it changes. **Sync now** and the page's refresh action also fetch authoritative status from Cashfree if a webhook is delayed.

## Amount and status rules

- CSC application expected amount comes from the registration fee saved in BFS (or that application’s recorded registration fee).
- Customer Lead expected amount is entered when the link is attached.
- The dashboard displays the actual Cashfree amount received against the expected amount as **MATCHED**, **UNDERPAID**, or **OVERPAID**.
- A CSC application moves to **Manual verification pending** only after Cashfree confirms a full payment at least equal to the expected fee. Payment does not approve the applicant or create agent access.
- A normal Customer Lead receives payment metadata only. It does not become a CSC Agent Application or create an agent login.
- A second link cannot be attached to the same target while an earlier external payment is active/paid. A second website checkout is blocked while the external link is unresolved.
- If the same application has already been paid through another Cashfree order/link, the external payment is flagged for duplicate-payment review.

## Important operational notes

- Cashfree API credentials remain in Netlify environment variables; never put them in React code, GitHub commits or this document.
- A link must belong to the same Cashfree environment selected by `CASHFREE_ENV` on the deployed backend.
- If a successful order’s payer phone/email does not match the selected BFS record, automatic reconciliation stops and the admin is notified. Correct the record or inspect the Cashfree transaction before taking further action.
- An overpayment is recorded and flagged; this feature does not automatically refund excess money. Cashfree refunds are performed against the underlying PG order, not against the link itself.
- After configuring the Cashfree webhook, test in **Sandbox** first using a dedicated test application/lead and a one-time payment link. Test paid, failed/unpaid, expired/cancelled and (for lead records only) partial-payment states before enabling this workflow for live collections.
