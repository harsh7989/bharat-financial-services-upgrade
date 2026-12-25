# BFS loan tele-verification application form — design and release contract

## Status

Design baseline for the feature branch `feature/loan-televerification-form`, based on the first uploaded reference (`Example.pdf`) and the current application code. A second reference form was mentioned by the requester but has not yet been received. Reconcile its field annotations before freezing the final field list.

This is a BFS internal lead/application-capture record. It is not a lender's statutory application, sanction letter, Key Facts Statement (KFS), agreement, or promise of approval.

## Existing behaviour to preserve

- Keep the existing lead creation and lead summary workflow.
- Keep the existing configurable short telephone questionnaire (`verificationQuestions`) and its history under `leads/{leadId}/verifications`.
- Keep customer document uploads, private downloads, replacements, deletion permissions, and admin-only visit photographs.
- Keep existing agent application approval and agent-ID provisioning.
- Do not merge the new structured form into the old short questionnaire. They are separate records and separate PDF outputs.
- No public Firestore reads/writes. All structured-form endpoints use Firebase Admin on Netlify and repeat role, lead ownership/assignment, programme-scope, session, and field-permission checks server-side.

## Reference-derived sections

The first reference is a four-page personal-loan application. It contains:

1. Sourcing details: source/sub-source, sourcing representative and code, login date, manager and manager code, loan account number, programme/scheme and document checklist.
2. Applicant: full name, parent/spouse name, mother's name, DOB, gender, dependants, marital status, PAN and residence type.
3. Contact/address: mobile, email, landlines, direct line/extension, WhatsApp, address, landmark, PIN, city, district, state, years at address/city, permanent-address flag.
4. Employment: salaried/self-employed/government, employer/business name, office/business address, company type, official phone/email, designation, nature of business, industry, experience, tenure at current job/business, monthly salary and ITR amount.
5. Loan: scheme, requested amount, approved amount, requested/approved tenure, purpose, estimated EMI, processing fee, other charges, insurance and disbursed amount.
6. Bank: bank name, branch, account number, IFSC and account-holder name.
7. Optional profile sections: vehicle ownership/type, wallet/banking/streaming/UPI/e-commerce usage, references, nominee and insurance.
8. Declaration, vernacular declaration and acknowledgement receipt.

The reference has handwritten/annotated sourcing instructions on page 1:
- Source type is Bharat Financial Services (automatic).
- Sub-source reflects Digital Seva/CSC or Banking Sales and the representative who submitted the lead.
- Sourcing representative name is automatically derived from the submitter; admin-created leads should show the admin name.
- Sourcing agent code is automatic from the submitting agent and omitted for admin-created leads.
- Login date is automatic.

Do not copy the example customer's data, lender name/logo, lender-specific declaration, marketing opt-in, credit-bureau authorization, indemnities, or legal acknowledgements. Those require lender-approved legal text and a separate consent/legal review.

## Automatic sourcing fields

Use trusted server-side identity and existing lead/agent records, never client-submitted values:
- BFS source type.
- Programme/sub-source derived from the immutable lead `agentType`.
- Submitter display name and submitter type.
- Agent ID only when the lead submitter is an approved agent and has an existing `agentProfiles/{uid}.agentId` (or matching verified Auth claim); leave blank for admin/staff-created leads.
- Lead-created/login date from Firestore server timestamp, rendered in Asia/Kolkata.
- BFS lead ID and form reference number.
- Form started/submitted timestamps and the authenticated verifier's name, email, UID and role.

Existing agent approvals already create a unique-format code (`BFS-AGT-<base36 timestamp>-<random suffix>`) and save it in agent profile, user profile, and custom claims. Reuse this canonical agent ID; do not invent a second code namespace or let the browser edit it. Improve uniqueness/registry only if implementation tests demonstrate a collision or missing-code path.

## Form sections and field behaviour

### A. Sourcing (read-only)
- Lead reference, created date, BFS source type, programme/sub-source, submitter name/type, agent code (when applicable).
- Manager name/code: manual fields unless a trusted BFS manager-directory source is added; never fabricate them.
- Login date: server-created timestamp.

### B. Applicant and contact (prefill from lead; verifier can propose corrections)
- Name, primary/alternate mobile, email, requested loan product, city/state.
- Parent/spouse name, mother's name, DOB, gender, dependants, marital status, residence type.
- Address, landmark, PIN, district, state, current-address/current-city duration, permanent-address flag.
- Phone/email contact channels only where relevant.

### C. Employment (conditional)
- Salaried: employer, employer type, designation, department/nature of work, office address/contact, current job tenure, total experience, net monthly income, ITR/income proof status.
- Self-employed/business: business/trade name, constitution/company type, industry/nature, business address/contact, years operating, current business tenure, monthly income/turnover or ITR details as required by lender.
- Do not require salaried fields for self-employed applicants or vice versa.

### D. Loan request (product-aware)
- Common: requested amount, separate indicative offered/discussed amount and tenure, requested tenure, purpose, scheme/product name, proposed repayment mode, estimated EMI (clearly marked indicative).
- Home loan: property purpose (purchase/construction/renovation/balance transfer), property type/location, seller/builder, approximate property value and own contribution where known.
- Loan against property: property type/location/ownership, estimated value, existing encumbrance/loan, intended use.
- New car: make/model/variant, dealer, on-road price, down payment.
- Used car: make/model/variant/year, registration/valuation, seller, existing finance where applicable.
- Personal loan: stated purpose, employment/income/obligation details.
- Conditional fields are optional unless the relevant product makes them essential. Keep the existing lead loan value as the prefilled product, but store this form's snapshot separately.

### E. Bank and identity cross-check
- Capture document types provided and verification result.
- Avoid collecting full Aadhaar numbers.
- PAN and bank-account data are high-sensitivity fields. Default design is masked/last-four capture for internal cross-check; where a lender genuinely requires the full value, use the lender's approved secure channel rather than broadening BFS staff visibility. Never expose full values in list endpoints, logs, audit metadata, or general lead objects.
- Bank name, branch, IFSC and account-holder name may be recorded; account number should be last four only unless a reviewed encryption and access-control design is approved.

### F. References / nominee / digital profile
- Make references/nominee optional and collect only if the product/lender requires them.
- Do not collect streaming-app, wallet, e-commerce, vehicle-ownership or other digital-behaviour fields by default; the reference form contains these, but they are not necessary for the core BFS lead workflow without a documented lender requirement and privacy notice.
- Do not copy generic marketing consent or broad third-party sharing language from the lender form.

### G. Post-sanction and disbursement (separate later stage)
- Customer-requested amount, BFS/partner-discussed indicative offer, lender-sanctioned/approved amount, and actual disbursed amount remain four separate figures. Also record approved tenure, lender scheme/product, processing fee, other charges, insurance premium, disbursement date and lender loan account reference.
- Keep requested, approved/sanctioned and actually disbursed values distinct; never overwrite the requested amount with sanctioned/disbursed values.
- Only users with explicit outcome-update permission may enter/change these post-sanction fields. Record who changed them and when. Values must be sourced from lender communication/documents and labelled as reported/confirmed by the lender, not as BFS-approved.

### H. Call outcome and verifier attestation
- Call status: connected, no answer, callback requested, wrong number, customer unavailable, declined.
- Call timestamp and verifier identity come from the server.
- Capture language used, customer-confirmed/corrected details, callback date/time, concise remarks.
- Record that information was read back to the customer and whether the customer confirmed it. This is an operational attestation, not a digital signature or lender consent.
- If calls are recorded, provide separate clear notice and capture consent before recording; this feature does not record audio.

## UI placement

Within the lead detail, provide distinct navigation:
- **Application Form** — new structured form.
- **Questionnaire** — existing configurable yes/no/multiple-choice telephone questionnaire, unchanged.
- **Supporting Documents** — existing document upload/list/preview/replace/delete.
- **Visit Photos** — existing admin-only visit images.

Keep the form content before supporting files in the combined PDF. Do not move or delete uploaded documents or visit photos.

## Permissions

Add explicit staff permissions (not implied merely by `leads.read_all`):
- `televerification.read`: read structured form and revision/history.
- `televerification.create`: create the first form / complete a call.
- `televerification.update`: update an existing draft with optimistic revision checking.
- `televerification.outcome_update`: update sanctioned/disbursed outcome fields only.
- `televerification.export`: generate/download the standalone form PDF.

Admin is allowed, subject to System Owner guard. Agents may create/read/update only for leads they own (never other agents' leads) and only if enabled by the agent workflow policy. Staff must pass live staffAccess, role, auth_time, permission, lead assignment/ownership and programme-scope checks on every endpoint. Business Admin/Operations Manager and Verification Officer grants must be explicit and documented; custom roles receive no implicit grants.

The read-only Auditor may receive read access only if the existing business policy expects it, but must not receive create/update/outcome permissions by inheritance.

## Storage and audit model

- Keep lead core documents compact. Store the structured form in a backend-only subcollection such as `leads/{leadId}/loanTeleverification/current`.
- Append immutable revisions under `leads/{leadId}/loanTeleverification/revisions/{revisionId}`.
- Store a schema version and field-level provenance (lead-prefilled, server-derived, verifier-entered, lender-reported).
- Writes use transactions with `expectedRevision`, unique submission ID/idempotency, strict field allowlists, length/range/date/enum validation, server timestamps and atomic audit records.
- Audit metadata contains changed field names and record/revision IDs only; never raw PAN, bank data, reference phone numbers, or form payloads.
- Do not trust client-provided submitter, agent code, caller identity, source type, timestamps, status, or permission flags.
- No direct Firestore client read/write rules for this data.

## PDF outputs

1. Standalone **Telephone Verification Form PDF**: structured form and call/verifier metadata only; no supporting documents or visit photographs. Keep it separate from the existing short questionnaire PDF/history.
2. Existing **Final Customer File PDF**: preserve lead summary, attachments, and visit photos. Add explicit options to include/exclude the structured application form and existing short-questionnaire record(s). Include the structured form before the supporting documents when selected.
3. Requested, sanctioned and disbursed loan amounts must appear in separate labelled fields.
4. Paginate sections so headings stay with their first content row. In particular, the Visit Photographs heading must share the page with the first photo when space permits; otherwise move heading and photo together to the next page, then continue subsequent photos on following pages.
5. Never include admin-only internal notes, hidden sensitive values, or unsecured object keys. Use private storage, existing file-job ownership/idempotency, rate limits, and short-lived signed downloads.

## Required tests

- Unit tests for schema allowlist, required/optional rules, loan-type conditional validation, employment branches, masking, date/currency/range validation, and provenance.
- API/authorization tests: unauthenticated denial, wrong lead denial, agent owner allowed, agent non-owner denied, staff assigned allowed, unassigned denied, wrong programme denied, suspended/stale staff denied, Auditor read-only, no implied sensitive permissions, post-disbursement-only permission.
- Concurrency/idempotency tests: stale expectedRevision conflict, repeated request no duplicate, concurrent save cannot lose a newer revision.
- PDF tests: standalone PDF has form only; final PDF toggles include/exclude correctly; docs and visit images remain separate attachments; headings are not stranded; no private internal notes or raw sensitive values leak.
- Emulator tests against the actual Firestore rules (backend-only collection stays client-inaccessible).
- Build, source syntax, full unit tests, dependency audit, and Netlify preview.
- Manual acceptance: one test lead per product family; salaried and self-employed applicants; agent vs admin-created source; field masking; save/edit/history; standalone PDF; final PDF each toggle; visit-photo pagination; role-denial cases.

## Privacy, lending and legal boundary

The example is a lender-branded Hero FinCorp application. Use it only as a content reference, not as a template to clone. BFS should not represent itself as the lender, issue a sanction, calculate an official APR/KFS, or obtain lender-specific consents/declarations unless the lender supplies approved wording and authorises the workflow.

RBI's KFS directions apply to regulated entities (including banks and NBFCs) for applicable retail/MSME term loans; BFS should preserve the lender's official KFS as a lender-issued record rather than substitute this internal form. RBI outsourcing guidance states the regulated entity retains responsibility for outsourced service-provider conduct and customer confidentiality. The Digital Personal Data Protection Rules, 2025 have staged commencement; design for notice, purpose limitation, access controls, retention and rights from the outset and obtain a legal review before production handling of sensitive data.

## Outstanding input

The requester mentioned two reference forms; only `Example.pdf` is currently available. Reconcile the second form and its handwritten/field automation notes before finalizing the exact field set.


### Customer call consent and completion

The form records whether the customer consented to continue the telephone verification separately from whether the customer confirmed the details read back. A no-answer/callback/declined attempt remains a draft; it cannot be marked completed. Completion requires a connected call, explicit recorded consent, customer confirmation, and minimum product-specific applicant/address/employment/loan details. This is an internal operational record, not a lender declaration or consent for unrelated marketing, credit-bureau or third-party processing.


### PDF script support and release gate

The current PDF generators use pdf-lib Standard Helvetica and intentionally normalize unsupported characters. They are Latin/English-safe but do not provide reliable Devanagari shaping. Before using the PDF workflow for Hindi-script names or remarks, embed and license a Unicode font with correct Indic shaping and add rendered-PDF tests covering Devanagari conjuncts, matras, punctuation and mixed-script values. Until that is completed, enter text for PDF export in Latin transliteration; this limitation must be shown in the live form/help text.

The supplied reference is a Hero FinCorp personal-loan application. Its lender-specific legal, marketing, credit-bureau and broad third-party declarations have not been copied. BFS must approve its own customer notice/consent wording, privacy notice, purpose, retention, access and deletion policy before production use.

