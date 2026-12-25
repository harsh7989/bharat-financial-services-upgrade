import { randomUUID } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { db, FieldValue } from './shared/admin.mjs';
import { wrapPdfText, paginatePdfColumns, drawPdfColumnChunk } from './shared/pdf-layout.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { assertStaffLeadAccess } from './shared/access-control.mjs';
import { staffAuthTimeIsFresh } from './shared/staff-session.mjs';
import { withEffectiveStaffPermissions } from './shared/staff-role-permissions.mjs';
import { isAgentSuspended } from './shared/agent-access.mjs';
import { putObject, deleteObject } from './shared/r2.mjs';
import { SAFE_FREE_STORAGE_BYTES } from './shared/storage-usage.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, methodNotAllowed } from './shared/http.mjs';

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 44;
const safeText = value => String(value ?? 'Not provided')
  .replace(/₹/g, 'INR ')
  .replace(/[\u2018\u2019]/g, "'")
  .replace(/[\u201C\u201D]/g, '"')
  .replace(/[\u2013\u2014]/g, '-')
  .replace(/[^\u0000-\u00FF]/g, '?')
  .replace(/[\r\n]+/g, ' ');

function formatDate(value) {
  if (!value) return 'Not provided';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not provided' : date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
}
function formatMoney(value) {
  return value === null || value === undefined || value === ''
    ? 'Not provided'
    : 'INR ' + Number(value).toLocaleString('en-IN');
}
function drawWrapped(page, text, x, y, maxWidth, font, size, color = rgb(0.15,0.18,0.22), lineHeight = 13) {
  const words = safeText(text).split(/\s+/);
  let line = '';
  for (const word of words) {
    const candidate = line ? line + ' ' + word : word;
    if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) {
      page.drawText(line, { x, y, font, size, color });
      y -= lineHeight;
      line = word;
    } else line = candidate;
  }
  if (line) {
    page.drawText(line, { x, y, font, size, color });
    y -= lineHeight;
  }
  return y;
}

function createRenderer(pdf, regular, bold) {
  const muted = rgb(0.39,0.44,0.51);
  let page;
  let y;

  function newPage(title = '') {
    page = pdf.addPage([PAGE_W, PAGE_H]);
    page.drawRectangle({ x: 0, y: PAGE_H - 105, width: PAGE_W, height: 105, color: rgb(0.05,0.17,0.30) });
    page.drawText('BHARAT FINANCIAL SERVICES', { x: MARGIN, y: PAGE_H - 48, font: bold, size: 16, color: rgb(1,1,1) });
    page.drawText('LOAN APPLICATION', { x: MARGIN, y: PAGE_H - 72, font: bold, size: 10, color: rgb(0.78,0.88,0.97) });
    y = PAGE_H - 132;
    if (title) section(title);
  }

  function ensure(height = 40) {
    if (!page || y < MARGIN + height) newPage();
  }

  function section(title) {
    ensure(52);
    page.drawRectangle({ x: MARGIN, y: y - 5, width: PAGE_W - MARGIN * 2, height: 21, color: rgb(0.90,0.94,0.97) });
    page.drawText(safeText(title.toUpperCase()), { x: MARGIN + 7, y: y + 1, font: bold, size: 9, color: rgb(0.05,0.17,0.30) });
    y -= 30;
  }

  function row(label, value) {
    const labelText = safeText(label);
    const valueText = safeText(value);
    const labelWidth = 190;
    const columnGap = 14;
    const valueWidth = PAGE_W - MARGIN * 2 - labelWidth - columnGap;
    const labelLines = wrapPdfText(labelText, bold, 8.5, labelWidth);
    const valueLines = wrapPdfText(valueText, regular, 8.5, valueWidth);
    const freshPageLines = Math.floor((PAGE_H - 132 - MARGIN - 5) / 12);
    const pageChunks = paginatePdfColumns(labelLines, valueLines, freshPageLines);
    const availableLines = Math.max(0, Math.floor((y - MARGIN - 5) / 12));

    if (pageChunks.length > 1 || pageChunks[0].lineCount > availableLines) newPage();

    pageChunks.forEach((chunk, chunkIndex) => {
      if (chunkIndex > 0) newPage();
      const rowHeight = drawPdfColumnChunk({
        page,
        labelLines: chunk.labelLines,
        valueLines: chunk.valueLines,
        labelX: MARGIN,
        valueX: MARGIN + labelWidth + columnGap,
        labelWidth,
        valueWidth,
        pageWidth: PAGE_W,
        baselineY: y,
        lineHeight: 12,
        labelFont: bold,
        valueFont: regular,
        labelSize: 8.5,
        valueSize: 8.5,
        labelColor: muted,
        valueColor: rgb(0.12,0.15,0.19),
      });
      y -= rowHeight;
    });
  }

  function note(text) {
    ensure(42);
    y = drawWrapped(page, text, MARGIN, y, PAGE_W - MARGIN * 2, regular, 8.5, muted, 12) - 7;
  }

  return { newPage, section, row, note, get page() { return page; }, get y() { return y; } };
}

function field(renderer, label, value) {
  if (value === undefined || value === null || value === '') return;
  renderer.row(label, value);
}
function addFormSections(renderer, current) {
  const form = current.form || {};
  const source = current.sourceSnapshot || {};
  const verifier = current.verifier || {};
  renderer.section('Reference and sourcing');
  field(renderer, 'BFS form reference', source.formReference);
  field(renderer, 'BFS lead reference', current.leadId);
  field(renderer, 'Source type', source.sourceType);
  field(renderer, 'Programme', source.programme);
  field(renderer, 'Sub-source', source.subSourceType);
  field(renderer, 'Sourcing representative', source.submitterName);
  field(renderer, 'Sourcing agent code', source.agentCode || 'Not applicable for BFS-created lead');
  field(renderer, 'Login date (IST)', source.loginDate);
  field(renderer, 'Manager name', form.manager?.name);
  field(renderer, 'Manager code', form.manager?.code);
  field(renderer, 'Form revision', current.revision);
  field(renderer, 'Form status', current.formStatus);

  renderer.section('Applicant details');
  const applicant = form.applicant || {};
  field(renderer, 'Applicant name', applicant.name);
  field(renderer, 'Father / spouse name', applicant.fatherOrSpouseName);
  field(renderer, 'Mother name', applicant.motherName);
  field(renderer, 'Date of birth', formatDate(applicant.dateOfBirth));
  field(renderer, 'Gender', applicant.gender);
  field(renderer, 'Dependants', applicant.dependents);
  field(renderer, 'Marital status', applicant.maritalStatus);
  field(renderer, 'Residence type', applicant.residenceType);

  renderer.section('Contact and address');
  const contact = form.contact || {};
  const address = form.address || {};
  field(renderer, 'Primary mobile', contact.primaryMobile);
  field(renderer, 'Alternate mobile', contact.alternateMobile);
  field(renderer, 'Email', contact.email);
  field(renderer, 'Home landline', contact.landlineHome);
  field(renderer, 'Office landline', contact.landlineOffice);
  field(renderer, 'WhatsApp', contact.whatsapp);
  field(renderer, 'Address', address.line1);
  field(renderer, 'Nearest landmark', address.landmark);
  field(renderer, 'PIN code', address.pinCode);
  field(renderer, 'City', address.city);
  field(renderer, 'District', address.district);
  field(renderer, 'State', address.state);
  field(renderer, 'Years at current address', address.yearsCurrentAddress);
  field(renderer, 'Years in current city', address.yearsCurrentCity);
  field(renderer, 'Permanent address', address.isPermanent === true ? 'Yes' : address.isPermanent === false ? 'No' : '');

  renderer.section('Employment and income');
  const employment = form.employment || {};
  field(renderer, 'Employment type', employment.type);
  field(renderer, 'Organisation / business', employment.organisation);
  field(renderer, 'Organisation type', employment.organisationType);
  field(renderer, 'Office / business address', employment.officeAddress);
  field(renderer, 'Office landmark', employment.officeLandmark);
  field(renderer, 'Office PIN', employment.officePinCode);
  field(renderer, 'Office city / district / state', [employment.officeCity, employment.officeDistrict, employment.officeState].filter(Boolean).join(', '));
  field(renderer, 'Official phone', employment.officialPhone);
  field(renderer, 'Official email', employment.officialEmail);
  field(renderer, 'Designation', employment.designation);
  field(renderer, 'Nature of work / business', employment.natureOfWork);
  field(renderer, 'Industry type', employment.industryType);
  field(renderer, 'Total experience (years)', employment.totalExperienceYears);
  field(renderer, 'Current job / business tenure (years)', employment.currentTenureYears);
  field(renderer, 'Net monthly income', formatMoney(employment.netMonthlyIncome));
  field(renderer, 'Last year ITR amount', formatMoney(employment.lastYearItrAmount));

  renderer.section('Loan requirement and product details');
  const loan = form.loan || {};
  const product = loan.productDetails || {};
  field(renderer, 'Loan product', loan.product);
  field(renderer, 'Scheme', loan.schemeName);
  field(renderer, 'Requested loan amount — customer stated', formatMoney(loan.requestedAmount));
  field(renderer, 'Offered / discussed amount — indicative only', formatMoney(loan.offeredAmount));
  field(renderer, 'Offered / discussed tenure (months)', loan.offeredTenureMonths);
  field(renderer, 'Requested tenure (months)', loan.requestedTenureMonths);
  field(renderer, 'Purpose', loan.purpose);
  field(renderer, 'Estimated EMI (indicative)', formatMoney(loan.estimatedEmi));
  field(renderer, 'Proposed repayment mode', loan.repaymentMode);
  for (const [key,label] of [
    ['propertyPurpose','Property purpose'],['propertyType','Property type'],['propertyAddress','Property location'],
    ['propertyValue','Estimated property value'],['ownContribution','Own contribution'],['sellerOrBuilder','Seller / builder'],
    ['existingPropertyLoan','Existing property loan'],['vehicleMake','Vehicle make'],['vehicleModel','Vehicle model'],
    ['vehicleVariant','Vehicle variant'],['vehicleYear','Vehicle year'],['vehicleRegistrationLast4','Vehicle registration (last four)'],
    ['dealerName','Dealer name'],['onRoadPrice','On-road price'],['downPayment','Down payment'],
    ['usedVehicleValuation','Used vehicle valuation'],['sellerName','Seller name'],
  ]) {
    const value = product[key];
    if (value !== undefined && value !== null && value !== '') field(renderer, label, ['propertyValue','ownContribution','onRoadPrice','downPayment','usedVehicleValuation'].includes(key) ? formatMoney(value) : value);
  }

  renderer.section('Bank and identity cross-check');
  const bank = form.bank || {};
  const kyc = form.kyc || {};
  field(renderer, 'Bank name', bank.bankName);
  field(renderer, 'Branch', bank.branchName);
  field(renderer, 'IFSC', bank.ifsc);
  field(renderer, 'Account holder', bank.accountHolderName);
  field(renderer, 'Bank account (last four)', bank.accountLast4);
  field(renderer, 'PAN (last four only)', kyc.panLast4);
  field(renderer, 'Identity proof type', kyc.identityProofType);
  field(renderer, 'Identity document (last four)', kyc.identityNumberLast4);
  field(renderer, 'Documents stated as provided', (form.documentsProvided || []).join(', '));

  if (Array.isArray(form.references) && form.references.length) {
    renderer.section('References');
    form.references.forEach((item, index) => {
      field(renderer, 'Reference ' + (index + 1) + ' name', item.name);
      field(renderer, 'Reference ' + (index + 1) + ' contact (last four)', item.contactLast4);
      field(renderer, 'Reference ' + (index + 1) + ' relationship', item.relationship);
    });
  }
  if (form.nominee && Object.values(form.nominee).some(value => value !== '' && value !== null && value !== undefined)) {
    renderer.section('Nominee details');
    field(renderer, 'Nominee name', form.nominee.name);
    field(renderer, 'Relationship', form.nominee.relationship);
    field(renderer, 'Gender', form.nominee.gender);
    field(renderer, 'Contact (last four)', form.nominee.contactLast4);
  }

  renderer.section('Telephone call and customer confirmation');
  const call = form.call || {};
  field(renderer, 'Call outcome', call.outcome);
  field(renderer, 'Language used', call.language);
  field(renderer, 'Customer consented to continue verification', call.customerConsent === true ? 'Yes' : call.customerConsent === false ? 'No' : 'Not recorded');
  field(renderer, 'Information read back / customer confirmed', call.customerConfirmed === true ? 'Yes' : call.customerConfirmed === false ? 'No' : 'Not recorded');
  field(renderer, 'Callback date', formatDate(call.callbackAt));
  field(renderer, 'Call remarks', call.remarks);
  field(renderer, 'Verified by', verifier.name || verifier.email);
  field(renderer, 'Verifier role', verifier.role);
  field(renderer, 'Form last saved', formatDate(current.updatedAt?.toDate?.() || current.updatedAt));

  if (form.postSanction && Object.values(form.postSanction).some(value => value !== '' && value !== null && value !== undefined)) {
    renderer.section('Lender-reported sanction and disbursement — not a BFS sanction');
    const post = form.postSanction;
    field(renderer, 'Approved / sanctioned amount', formatMoney(post.approvedAmount));
    field(renderer, 'Approved tenure (months)', post.approvedTenureMonths);
    field(renderer, 'Processing fees', formatMoney(post.processingFees));
    field(renderer, 'Other charges', formatMoney(post.otherCharges));
    field(renderer, 'Insurance amount', formatMoney(post.insuranceAmount));
    field(renderer, 'Actually disbursed amount', formatMoney(post.disbursedAmount));
    field(renderer, 'Disbursement date', formatDate(post.disbursementDate));
    field(renderer, 'Lender loan account (last four)', post.lenderLoanAccountLast4);
    field(renderer, 'Outcome reported by', post.reportedBy);
  }

  renderer.note('This is an internal Bharat Financial Services customer-information and telephone-verification record. An indicative offered amount is not a lender commitment. This is not a lender-issued sanction letter, Key Facts Statement (KFS), loan agreement, approval, or guarantee of disbursement. Any sanction and disbursement amounts shown are recorded as reported lender outcomes.');
}

function assertCurrentStaffExport(user, access, role, lead) {
  const effectiveRole = withEffectiveStaffPermissions(role);
  if (!access || access.active !== true || access.roleId !== user.staffRoleId ||
      effectiveRole?.active !== true ||
      !staffAuthTimeIsFresh(user.claims?.auth_time, access.validAfter) ||
      effectiveRole?.permissions?.['televerification.export'] !== true) {
    throw Object.assign(new Error('Your current staff session or export permission is no longer valid.'), { status: 403 });
  }
  assertStaffLeadAccess({ ...user, staffRole: effectiveRole }, lead, 'televerification.export');
  return effectiveRole;
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  let objectKey = '';
  let reservedBytes = 0;
  let storageReserved = false;

  try {
    const user = await requireUser(request, ['admin','agent','staff']);
    await rateLimit(user, 'generate-loan-televerification-pdf', 10, 60 * 60 * 1000);
    const body = await parseJson(request);
    const leadId = typeof body?.leadId === 'string' ? body.leadId.trim() : '';
    if (!leadId) return json(400, { error: 'Lead ID is required.' });
    const { ref: leadRef } = await getLeadForUser(user, leadId, 'televerification.read');
    await getLeadForUser(user, leadId, 'televerification.export');
    const [leadSnap, currentSnap] = await Promise.all([
      leadRef.get(),
      leadRef.collection('loanTeleverification').doc('current').get(),
    ]);
    if (!leadSnap.exists || !currentSnap.exists) return json(404, { error: 'A saved tele-verification form was not found.' });
    const lead = leadSnap.data();
    const current = currentSnap.data();
    if (!['draft','completed'].includes(current.formStatus)) return json(409, { error: 'Save the telephone verification form before exporting its PDF.' });

    const canSeeOutcome = user.role === 'admin' || (user.role === 'staff' && user.staffRole?.permissions?.['televerification.outcome_update'] === true);
    const outcomeIncluded = canSeeOutcome && Object.values(current.form?.postSanction || {}).some(value => value !== '' && value !== null && value !== undefined);
    const visibleCurrent = canSeeOutcome ? current : { ...current, form: { ...(current.form || {}), postSanction: {} } };
    const pdf = await PDFDocument.create();
    const regular = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const renderer = createRenderer(pdf, regular, bold);
    renderer.newPage();
    if (current.formStatus === 'draft') {
      renderer.note('DRAFT — INCOMPLETE RECORD. This PDF reflects the saved draft only; it is not a completed tele-verification and must not be treated as a verified application.');
    }
    addFormSections(renderer, visibleCurrent);
    const bytes = Buffer.from(await pdf.save({ useObjectStreams: true }));
    if (bytes.length > 8 * 1024 * 1024) return json(413, { error: 'The generated form is too large to store safely.' });

    const fileId = randomUUID();
    objectKey = `private/leads/${leadId}/televerification/${fileId}.pdf`;
    reservedBytes = bytes.length;
    const usageRef = db.collection('settings').doc('r2Storage');
    await db.runTransaction(async tx => {
      const snap = await tx.get(usageRef);
      const usage = snap.exists ? snap.data() : {};
      if (Number(usage.usedBytes || 0) + Number(usage.reservedBytes || 0) + reservedBytes > SAFE_FREE_STORAGE_BYTES) {
        throw Object.assign(new Error('Private storage is near its configured safe limit.'), { status: 413 });
      }
      tx.set(usageRef, {
        usedBytes: Number(usage.usedBytes || 0),
        reservedBytes: Number(usage.reservedBytes || 0) + reservedBytes,
        limitBytes: SAFE_FREE_STORAGE_BYTES,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });
    storageReserved = true;

    await putObject(objectKey, bytes, 'application/pdf');

    const metadataRef = leadRef.collection('televerificationPdfs').doc(fileId);
    const auditRef = db.collection('auditLogs').doc(randomUUID());
    await db.runTransaction(async tx => {
      const [freshLead, freshForm, usageSnap, accessSnap, roleSnap, ownerSnap] = await Promise.all([
        tx.get(leadRef),
        tx.get(leadRef.collection('loanTeleverification').doc('current')),
        tx.get(usageRef),
        user.role === 'staff' ? tx.get(db.collection('staffAccess').doc(user.uid)) : Promise.resolve(null),
        user.role === 'staff' ? tx.get(db.collection('staffRoles').doc(user.staffRoleId)) : Promise.resolve(null),
        user.role === 'admin' ? tx.get(db.collection('settings').doc('adminBootstrap')) : Promise.resolve(null),
      ]);
      if (!freshLead.exists || !freshForm.exists || Number(freshForm.data().revision) !== Number(current.revision)) {
        throw Object.assign(new Error('The form changed while the PDF was being generated. Reload and export the latest revision.'), { status: 409 });
      }
      if (user.role === 'admin') {
        if (ownerSnap?.data()?.uid !== user.uid) throw Object.assign(new Error('System Owner access changed. Sign in again.'), { status: 403 });
      } else if (user.role === 'staff') {
        const liveRole = assertCurrentStaffExport(user, accessSnap?.data(), roleSnap?.exists ? { id: roleSnap.id, ...roleSnap.data() } : null, freshLead.data());
        if (outcomeIncluded && liveRole.permissions?.['televerification.outcome_update'] !== true) {
          throw Object.assign(new Error('Your sanction/disbursement permission changed. Refresh before exporting.'), { status: 403 });
        }
      } else if (user.role === 'agent') {
        const [profileSnap, agentSnap] = await Promise.all([
          tx.get(db.collection('users').doc(user.uid)),
          tx.get(db.collection('agentProfiles').doc(user.uid)),
        ]);
        if (freshLead.data().ownerUid !== user.uid || isAgentSuspended({
          userProfile: profileSnap.exists ? profileSnap.data() : null,
          agentProfile: agentSnap.exists ? agentSnap.data() : null,
        })) {
          throw Object.assign(new Error('Your agent access changed. Sign in again.'), { status: 403 });
        }
      }

      const usage = usageSnap.exists ? usageSnap.data() : {};
      tx.set(usageRef, {
        usedBytes: Number(usage.usedBytes || 0) + reservedBytes,
        reservedBytes: Math.max(0, Number(usage.reservedBytes || 0) - reservedBytes),
        limitBytes: SAFE_FREE_STORAGE_BYTES,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      tx.create(metadataRef, {
        fileId, leadId, objectKey,
        fileName: `${leadId}-${current.formStatus === 'draft' ? 'Draft-' : ''}Telephone-Verification-Form.pdf`,
        contentType: 'application/pdf',
        size: reservedBytes,
        revision: current.revision,
        createdByUid: user.uid,
        createdByName: user.claims?.name || user.email || 'BFS user',
        createdAt: FieldValue.serverTimestamp(),
      });
      tx.create(auditRef, {
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: user.role,
        action: 'loan-televerification.pdf-generated',
        targetType: 'lead',
        targetId: leadId,
        metadata: { fileId, revision: current.revision, size: reservedBytes },
        createdAt: FieldValue.serverTimestamp(),
      });
    });

    return json(201, { ok: true, fileId, revision: current.revision, formStatus: current.formStatus, fileName: `${leadId}-${current.formStatus === 'draft' ? 'Draft-' : ''}Telephone-Verification-Form.pdf` });
  } catch (error) {
    console.error('generate-loan-televerification-pdf', error);
    let objectRemoved = !storageReserved;
    if (storageReserved && objectKey) {
      // Delete even when putObject threw: a network timeout can occur after the
      // provider accepted the object. S3-compatible DeleteObject is idempotent.
      try { await deleteObject(objectKey); objectRemoved = true; }
      catch (cleanupError) {
        console.error('tele-verification PDF cleanup failed; storage reservation retained', cleanupError);
      }
    }
    if (storageReserved && reservedBytes && objectRemoved) {
      await db.runTransaction(async tx => {
        const ref = db.collection('settings').doc('r2Storage');
        const snap = await tx.get(ref);
        const usage = snap.exists ? snap.data() : {};
        tx.set(ref, {
          usedBytes: Number(usage.usedBytes || 0),
          reservedBytes: Math.max(0, Number(usage.reservedBytes || 0) - reservedBytes),
          limitBytes: Number(usage.limitBytes || SAFE_FREE_STORAGE_BYTES),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }).catch(() => {});
    }
    return json(errorStatus(error), { error: error.message || 'Could not generate the telephone verification PDF.' });
  }
};
