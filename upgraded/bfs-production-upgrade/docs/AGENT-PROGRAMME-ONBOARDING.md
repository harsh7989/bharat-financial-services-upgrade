# Agent programme onboarding

Bharat Financial Services has two agent programmes. The internal values remain stable for backward compatibility with existing accounts:

| Internal value | Website name |
|---|---|
| `csc` | Digital Seva Partner (CSC VLE) |
| `sales` | Banking Sales Representative |

Do not change the stored `csc` and `sales` values casually: they are used by Firebase custom claims, agent profiles, lead ownership and admin statistics. The established Agent ID format (`BFS-AGT-...`) is shared by both programmes; each profile separately stores its `agentType` and display label.

## Two supported onboarding routes

### 1. Candidate applies first

1. The candidate chooses Digital Seva Partner (CSC VLE) or Banking Sales Representative from the public website or workspace sign-in page.
2. The candidate creates an account and verifies the email address.
3. The candidate submits the role-specific form.
4. The server creates the application with a type-specific application fee.
5. When the selected programme has a fee, the candidate pays through the existing Cashfree website checkout. A zero-fee application skips checkout.
6. The candidate signs in to the applicant portal, uploads supporting documents and follows the manual review.

### 2. BFS creates the candidate record first

1. An administrator opens **Agent Applications & Onboarding → Add candidate manually**.
2. The administrator chooses the programme and enters the candidate's name, email, mobile and address. CSC candidates have CSC/business fields; Banking Sales candidates have bank, territory and sales-experience fields.
3. BFS creates an `account_claim_pending` record and reserves the email and mobile to prevent duplicates. No Firebase login or agent permissions are created at this stage.
4. The administrator receives a one-time invitation code. The code is stored only as a hash, expires after 30 days and is shown to the administrator once. Share it privately with the candidate.
5. The candidate creates an account using the exact email and mobile recorded by BFS, verifies the email, selects the invited programme and enters the invitation code.
6. The server verifies the email, mobile, programme, code and expiry before linking the Firebase UID to the candidate record. It removes the stored code hash after a successful claim.
7. If the invitation expires or is lost, an administrator can use **Issue new invitation code** on the unclaimed record. The previous code is invalidated.

The applicant portal also supports an existing verified account with no linked application: it offers a route to start an application or claim an invitation. An existing active administrator or agent account cannot be used to create a second candidate record.

## Programme-specific details and fees

- The Digital Seva Partner (CSC VLE) fee defaults to **₹499**.
- The Banking Sales Representative fee defaults to **₹0**. An administrator can configure a separate fee if the client later requires one.
- Both fees are editable under **Admin → Payments**. Use ₹0 only when the selected programme is intentionally fee-free.
- A fee is saved on each application at creation time. Changing the current fee does not silently change an existing candidate's recorded fee.
- A fee-waived application goes directly to manual review after the account is claimed; it still requires supporting documents and administrator approval.
- For applications requiring a payment, either the existing website Cashfree checkout or a unique Cashfree Payment Link attached by an administrator can be used. Do not start a second website checkout while an external link is unresolved.

## Approval and access

- Claiming an invitation creates/links an **applicant** account, not an active agent account.
- Applicants can upload documents only after they have claimed the record and are authenticated as the owner.
- At least one supporting document and the applicable verified payment (when a fee applies) are required before the existing approval action can activate an agent.
- Approval assigns the established `BFS-AGT-...` Agent ID, sets `role: agent`, and stores `agentType: csc` or `agentType: sales` in Firebase claims and the agent profile.
- Payment, a candidate record or an invitation code alone never grants agent access.
