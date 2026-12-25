import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  withEffectiveStaffPermissions,
} from '../netlify/functions/shared/staff-role-permissions.mjs';
import {
  assertCurrentStaffLeadMutation,
  assertStaffLeadAccess,
  assertStaffRoutePermission,
} from '../netlify/functions/shared/access-control.mjs';

const forbidden = error => error?.status === 403;
const assignedLead = {
  id: 'QA-LOAN-TV-001',
  ownerUid: 'lead-owner',
  assignedStaffUids: ['verify-1'],
  agentType: 'csc',
  loan: 'Personal Loan',
};

function staff(roleId, overrides = {}) {
  const role = withEffectiveStaffPermissions({
    id: roleId,
    builtIn: true,
    active: true,
    agentTypeScope: 'all',
    leadScope: 'assigned',
    permissions: { 'leads.read_assigned': true },
    ...overrides.role,
  });
  return {
    user: {
      uid: 'verify-1',
      role: 'staff',
      staffRoleId: roleId,
      staffRole: role,
      claims: { auth_time: 200 },
      ...overrides.user,
    },
    role,
    access: {
      active: true,
      roleId,
      validAfter: 199,
      ...overrides.access,
    },
  };
}

test('built-in operational roles receive form grants but custom roles do not', () => {
  const verifier = withEffectiveStaffPermissions({ id: 'verification_officer', builtIn: true, active: true, permissions: {} });
  assert.equal(verifier.permissions['televerification.read'], true);
  assert.equal(verifier.permissions['televerification.create'], true);
  assert.equal(verifier.permissions['televerification.update'], true);
  assert.equal(verifier.permissions['televerification.export'], true);
  assert.equal(verifier.permissions['televerification.outcome_update'], undefined);

  const telecaller = withEffectiveStaffPermissions({ id: 'telecaller', builtIn: true, active: true, permissions: {} });
  assert.equal(telecaller.permissions['televerification.create'], true);

  const operations = withEffectiveStaffPermissions({ id: 'operations_manager', builtIn: true, active: true, permissions: {} });
  assert.equal(operations.permissions['televerification.outcome_update'], true);

  const cscCoordinator = withEffectiveStaffPermissions({ id: 'csc_coordinator', builtIn: true, active: true, permissions: {} });
  assert.equal(cscCoordinator.permissions['televerification.create'], true);
  assert.equal(cscCoordinator.permissions['televerification.export'], true);

  const auditor = withEffectiveStaffPermissions({ id: 'auditor', builtIn: true, active: true, permissions: {} });
  assert.equal(auditor.permissions['televerification.read'], true);
  assert.equal(auditor.permissions['televerification.create'], undefined);
  assert.equal(auditor.permissions['televerification.update'], undefined);
  assert.equal(auditor.permissions['televerification.export'], undefined);

  const custom = { id: 'verification_officer', builtIn: false, active: true, permissions: {} };
  assert.equal(withEffectiveStaffPermissions(custom), custom);
});

test('assigned Verification Officer may read, create, update and export only within current lead scope', () => {
  const actor = staff('verification_officer');
  assert.doesNotThrow(() => assertStaffLeadAccess(actor.user, assignedLead, 'televerification.read'));
  assert.doesNotThrow(() => assertStaffRoutePermission(actor.user, 'get-loan-televerification'));
  assert.doesNotThrow(() => assertStaffRoutePermission(actor.user, 'generate-loan-televerification-pdf'));
  assert.doesNotThrow(() => assertCurrentStaffLeadMutation(actor.user, actor.access, actor.role, assignedLead, 'televerification.create'));
  assert.doesNotThrow(() => assertCurrentStaffLeadMutation(actor.user, actor.access, actor.role, assignedLead, 'televerification.update'));
  assert.doesNotThrow(() => assertCurrentStaffLeadMutation(actor.user, actor.access, actor.role, assignedLead, 'televerification.export'));
});

test('unassigned leads and wrong-programme leads are rejected', () => {
  const actor = staff('verification_officer');
  assert.throws(() => assertCurrentStaffLeadMutation(
    actor.user, actor.access, actor.role,
    { ...assignedLead, assignedStaffUids: ['someone-else'] },
    'televerification.create',
  ), forbidden);

  const cscOnly = staff('verification_officer', { role: { agentTypeScope: 'csc' } });
  assert.throws(() => assertCurrentStaffLeadMutation(
    cscOnly.user, cscOnly.access, cscOnly.role,
    { ...assignedLead, agentType: 'sales' },
    'televerification.create',
  ), forbidden);
});

test('suspension, stale auth time, inactive role or changed role blocks form mutation', () => {
  const suspended = staff('verification_officer', { access: { active: false } });
  assert.throws(() => assertCurrentStaffLeadMutation(suspended.user, suspended.access, suspended.role, assignedLead, 'televerification.create'), forbidden);

  const stale = staff('verification_officer', { access: { validAfter: 201 } });
  assert.throws(() => assertCurrentStaffLeadMutation(stale.user, stale.access, stale.role, assignedLead, 'televerification.create'), forbidden);

  const inactive = staff('verification_officer', { role: { active: false } });
  assert.throws(() => assertCurrentStaffLeadMutation(inactive.user, inactive.access, inactive.role, assignedLead, 'televerification.create'), forbidden);

  const changed = staff('verification_officer', { access: { roleId: 'loan_officer' } });
  assert.throws(() => assertCurrentStaffLeadMutation(changed.user, changed.access, changed.role, assignedLead, 'televerification.create'), forbidden);
});

test('read-only Auditor may read form but cannot save or export it', () => {
  const auditor = staff('auditor', { role: { leadScope: 'all', permissions: { 'leads.read_all': true } } });
  const lead = { ...assignedLead, assignedStaffUids: [] };
  assert.doesNotThrow(() => assertStaffLeadAccess(auditor.user, lead, 'televerification.read'));
  assert.throws(() => assertCurrentStaffLeadMutation(auditor.user, auditor.access, auditor.role, lead, 'televerification.create'), forbidden);
  assert.throws(() => assertCurrentStaffLeadMutation(auditor.user, auditor.access, auditor.role, lead, 'televerification.update'), forbidden);
  assert.throws(() => assertStaffRoutePermission(auditor.user, 'generate-loan-televerification-pdf'), forbidden);
});

test('Firestore rules keep the structured form subcollection backend-only', async () => {
  const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /match \/\{subcollection\}\/\{documentId\} \{\s*allow read, write: if false;/);
  assert.doesNotMatch(rules, /match \/loanTeleverification/);
});

test('LeadTools keeps structured application, quick questionnaire, supporting documents and visit photos separate', async () => {
  const source = await readFile(new URL('../src/LeadTools.jsx', import.meta.url), 'utf8');
  assert.match(source, /LoanTeleverificationForm/);
  assert.match(source, /Application Form/);
  assert.match(source, /Questionnaire/);
  assert.match(source, /Supporting Documents/);
  assert.match(source, /Visit Photos/);
  assert.match(source, /save-telephone-verification/);
  assert.match(source, /list-verification-questions/);
  assert.match(source, /includeLoanTeleverification/);
});

test('standalone PDF is built from the form only and does not include supporting files or visit images', async () => {
  const source = await readFile(new URL('../netlify/functions/generate-loan-televerification-pdf.mjs', import.meta.url), 'utf8');
  assert.match(source, /loanTeleverification/);
  assert.match(source, /televerificationPdfs/);
  assert.doesNotMatch(source, /getObjectBytes/);
  assert.doesNotMatch(source, /collection\('documents'\)/);
  assert.doesNotMatch(source, /collection\('visitImages'\)/);
  assert.match(source, /televerification\.export/);
});

test('final customer PDF includes the form only when explicitly selected and before supporting documents', async () => {
  const source = await readFile(new URL('../netlify/functions/build-final-customer-file-background.mjs', import.meta.url), 'utf8');
  assert.match(source, /includeLoanTeleverification: Boolean\(options\.includeLoanTeleverification\)/);
  assert.match(source, /options\.includeLoanTeleverification\s*\?\s*leadRef\.collection\('loanTeleverification'\)/);
  assert.ok(source.indexOf('if (options.includeLoanTeleverification)') < source.indexOf('// Document index includes unsupported/missing entries'));
  assert.match(source, /loanTeleverificationIncluded:Boolean\(options\.includeLoanTeleverification\)/);
  assert.match(source, /Complete and save the structured loan tele-verification form before including it/);
});

test('visit photographs share the section-title page when space permits and continue cleanly', async () => {
  const source = await readFile(new URL('../netlify/functions/build-final-customer-file-background.mjs', import.meta.url), 'utf8');
  assert.match(source, /page=addSectionTitle\(pdf,'ADMIN VISIT PHOTOGRAPHS',bold\)/);
  assert.match(source, /let visitY = y;/);
  assert.match(source, /function wrappedLineCount/);
  assert.match(source, /if \(availableForImage < 135\) \{/);
  assert.match(source, /ADMIN VISIT PHOTOGRAPHS — CONTINUED/);
  assert.match(source, /const maxH=Math\.max\(120,visitY-MARGIN-12\)/);
});


test('read-only users do not receive standalone PDF metadata from the form reader', async () => {
  const source = await readFile(new URL('../netlify/functions/get-loan-televerification.mjs', import.meta.url), 'utf8');
  assert.match(source, /televerification\.export/);
  assert.match(source, /Promise\.resolve\(null\)/);
  assert.match(source, /const pdfs = \(pdfsSnap\?\.docs \|\| \[\]\)\.map/);
});

test('offered, sanctioned and disbursed values remain separate from the requested amount', async () => {
  const schema = await readFile(new URL('../netlify/functions/shared/loan-televerification.mjs', import.meta.url), 'utf8');
  const standalone = await readFile(new URL('../netlify/functions/generate-loan-televerification-pdf.mjs', import.meta.url), 'utf8');
  const finalPdf = await readFile(new URL('../netlify/functions/build-final-customer-file-background.mjs', import.meta.url), 'utf8');
  assert.match(schema, /offeredAmount/);
  assert.match(schema, /offeredTenureMonths/);
  assert.match(standalone, /Offered \/ discussed amount — indicative only/);
  assert.match(standalone, /Approved \/ sanctioned amount/);
  assert.match(standalone, /Actually disbursed amount/);
  assert.match(finalPdf, /Offered \/ discussed amount — indicative only/);
});


test('standalone PDF generation and download require both form read and export access', async () => {
  const generator = await readFile(new URL('../netlify/functions/generate-loan-televerification-pdf.mjs', import.meta.url), 'utf8');
  const download = await readFile(new URL('../netlify/functions/create-download-url.mjs', import.meta.url), 'utf8');
  assert.match(generator, /getLeadForUser\(user, leadId, 'televerification\.read'\)/);
  assert.match(generator, /getLeadForUser\(user, leadId, 'televerification\.export'\)/);
  assert.match(download, /getLeadForUser\(user, leadId, 'televerification\.read'\)/);
  assert.match(download, /getLeadForUser\(user, leadId, 'televerification\.export'\)/);
});


test('download URL route has explicit Firebase Admin SDK dependency for application lookup', async () => {
  const source = await readFile(new URL('../netlify/functions/create-download-url.mjs', import.meta.url), 'utf8');
  assert.match(source, /import \{ db \} from '\.\/shared\/admin\.mjs'/);
  assert.match(source, /kind: isTeleverificationPdf \? 'televerification-pdf' : kind/);
});


test('standalone PDF cleanup attempts an idempotent delete after uncertain storage writes', async () => {
  const source = await readFile(new URL('../netlify/functions/generate-loan-televerification-pdf.mjs', import.meta.url), 'utf8');
  assert.match(source, /if \(storageReserved && objectKey\)/);
  assert.match(source, /await deleteObject\(objectKey\)/);
  assert.match(source, /storage reservation retained/);
});

test('form audit records changed section names, not raw customer answers', async () => {
  const source = await readFile(new URL('../netlify/functions/save-loan-televerification.mjs', import.meta.url), 'utf8');
  assert.match(source, /metadata: \{ revision: nextRevision, formStatus, changedFields \}/);
  assert.doesNotMatch(source, /metadata: \{[^}]*normalized/);
  assert.doesNotMatch(source, /metadata: \{[^}]*body\.form/);
});


test('consent and customer-confirmation select controls submit booleans to the API', async () => {
  const source = await readFile(new URL('../src/LoanTeleverificationForm.jsx', import.meta.url), 'utf8');
  assert.match(source, /path==='call\.customerConsent'\|\|path==='call\.customerConfirmed'/);
  assert.match(source, /e\.target\.value==='true'/);
});

test('validation errors preserve the form and only true revision conflicts request a refresh', async () => {
  const [form, api, save] = await Promise.all([
    readFile(new URL('../src/LoanTeleverificationForm.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/firebase.js', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/save-loan-televerification.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(save, /'REVISION_CONFLICT'/);
  assert.match(save, /typeof error\.code === 'string'/);
  assert.match(api, /typeof payload\.code === 'string'/);
  assert.match(form, /setRevisionConflict\(err\.code==='REVISION_CONFLICT'\)/);
  assert.doesNotMatch(form, /if\(err\.status===409\)/);
  assert.match(form, /await load\(\{silent:true\}\)/);
  assert.match(form, /submissionRef=useRef\(\{fingerprint:'',key:''\}\)/);
});

test('saved drafts can be exported only as clearly identified incomplete PDFs', async () => {
  const [form, generator] = await Promise.all([
    readFile(new URL('../src/LoanTeleverificationForm.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/generate-loan-televerification-pdf.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(form, /permissions\.canExport&&current&&/);
  assert.match(form, /Generate draft form PDF/);
  assert.match(generator, /!\['draft','completed'\]\.includes\(current\.formStatus\)/);
  assert.match(generator, /DRAFT — INCOMPLETE RECORD/);
});


test('PDF layouts wrap labels and values independently without dropping text', async () => {
  const helper = await readFile(new URL('../netlify/functions/shared/pdf-layout.mjs', import.meta.url), 'utf8');
  const [standalone, combined] = await Promise.all([
    readFile(new URL('../netlify/functions/generate-loan-televerification-pdf.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/build-final-customer-file-background.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(standalone, /wrapPdfText\(labelText, bold, 8\.5, labelWidth\)/);
  assert.match(standalone, /wrapPdfText\(valueText, regular, 8\.5, valueWidth\)/);
  assert.match(combined, /wrapPdfText\(labelText, bold, 8, labelWidth\)/);
  assert.match(combined, /wrapPdfText\(valueText, regular, 8\.5, valueWidth\)/);
  assert.match(helper, /splitLongWord/);
  assert.doesNotMatch(standalone, /labelText\.slice\(0, 44\)/);
  assert.doesNotMatch(combined, /labelText\.slice\(0, 60\)/);
});

test('loan PDFs say Loan Application while the lead dashboard says Telephone Verification', async () => {
  const [standalone, combined, leadTools, form] = await Promise.all([
    readFile(new URL('../netlify/functions/generate-loan-televerification-pdf.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/build-final-customer-file-background.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../src/LeadTools.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/LoanTeleverificationForm.jsx', import.meta.url), 'utf8'),
  ]);
  assert.match(standalone, /LOAN APPLICATION/);
  assert.doesNotMatch(standalone, /LOAN TELEPHONE VERIFICATION APPLICATION/);
  assert.match(combined, /addSectionTitle\(pdf, 'LOAN APPLICATION', bold\)/);
  assert.match(leadTools, />Telephone Verification<\/button>/);
  assert.match(form, /<h3>Telephone Verification<\/h3>/);
});

test('shared PDF text wrapper keeps normal and unbroken text inside each requested column width', async () => {
  const { wrapPdfText } = await import('../netlify/functions/shared/pdf-layout.mjs');
  const font = { widthOfTextAtSize: (value, size) => Array.from(value).length * size * 0.55 };
  const label = 'Requested loan amount - customer stated';
  const value = 'INR 84,59,459 and a long customer note that should wrap into the next line safely';
  const labelLines = wrapPdfText(label, font, 8.5, 95);
  const valueLines = wrapPdfText(value, font, 8.5, 120);
  const longWord = 'BFSREF12345678901234567890'.repeat(8);
  const longWordLines = wrapPdfText(longWord, font, 8.5, 35);
  assert.ok(labelLines.length > 1);
  assert.ok(valueLines.length > 1);
  assert.ok(longWordLines.length > 1);
  for (const line of labelLines) assert.ok(font.widthOfTextAtSize(line, 8.5) <= 95);
  for (const line of valueLines) assert.ok(font.widthOfTextAtSize(line, 8.5) <= 120);
  for (const line of longWordLines) assert.ok(font.widthOfTextAtSize(line, 8.5) <= 35);
  assert.equal(labelLines.join(' '), label);
  assert.equal(valueLines.join(' '), value);
  assert.equal(longWordLines.join(''), longWord);
});


test('long loan answers are not clipped and are split into page-safe aligned chunks', async () => {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const { wrapPdfText, paginatePdfColumns } = await import('../netlify/functions/shared/pdf-layout.mjs');
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const longAnswer = ('Customer explained the repayment source, current obligations, and requested tenure in detail. ').repeat(100);
  assert.ok(longAnswer.length > 2000);
  const labelLines = wrapPdfText('Customer explanation and special instructions', bold, 8.5, 190);
  const valueLines = wrapPdfText(longAnswer, regular, 8.5, 303);
  assert.ok(valueLines.length > 55, 'test answer should require a continuation page');
  for (const line of valueLines) assert.ok(regular.widthOfTextAtSize(line, 8.5) <= 303);
  const chunks = paginatePdfColumns(labelLines, valueLines, 55);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.lineCount <= 55));
  assert.equal(chunks.flatMap(chunk => chunk.labelLines).join(' '), labelLines.join(' '));
  assert.equal(chunks.flatMap(chunk => chunk.valueLines).join(' '), valueLines.join(' '));
});

test('both PDF renderers use safe page chunks and do not truncate loan field values at 500 characters', async () => {
  const [standalone, combined] = await Promise.all([
    readFile(new URL('../netlify/functions/generate-loan-televerification-pdf.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/build-final-customer-file-background.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(standalone, /paginatePdfColumns\(labelLines, valueLines, freshPageLines\)/);
  assert.match(combined, /paginatePdfColumns\(labelLines, valueLines, freshPageLines\)/);
  assert.doesNotMatch(standalone, /const valueText = safeText\(value\)[^;]*\.slice\(0,\s*500\)/);
  const combinedLoanSection = combined.slice(combined.indexOf('function addLoanTeleverificationSection'), combined.indexOf('async function generate'));
  assert.doesNotMatch(combinedLoanSection, /const valueText = safePdfText\(value\)[^;]*\.slice\(0,\s*500\)/);
  assert.match(standalone, /if \(chunkIndex > 0\) newPage\(\)/);
  assert.match(combinedLoanSection, /if \(chunkIndex > 0\) newContinuationPage\(\)/);
  assert.match(combined, /const lines = wrapPdfText\(safePdfText\(text \?\? ''\), font, size, maxWidth\)/);
});

test('shared PDF text wrapper keeps every line inside its own measured column with real Helvetica metrics', async () => {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const { wrapPdfText } = await import('../netlify/functions/shared/pdf-layout.mjs');
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const label = 'Requested loan amount - customer stated';
  const value = 'INR 84,59,459 and a long customer note that should wrap into the next line safely';
  const labelLines = wrapPdfText(label, bold, 8.5, 95);
  const valueLines = wrapPdfText(value, regular, 8.5, 120);
  const longWord = 'BFSREF12345678901234567890'.repeat(8);
  const longWordLines = wrapPdfText(longWord, regular, 8.5, 35);
  assert.ok(labelLines.length > 1);
  assert.ok(valueLines.length > 1);
  assert.ok(longWordLines.length > 1);
  for (const line of labelLines) assert.ok(bold.widthOfTextAtSize(line, 8.5) <= 95);
  for (const line of valueLines) assert.ok(regular.widthOfTextAtSize(line, 8.5) <= 120);
  for (const line of longWordLines) assert.ok(regular.widthOfTextAtSize(line, 8.5) <= 35);
  assert.equal(labelLines.join(' ').replace(/\s+/g,' '), label);
  assert.equal(valueLines.join(' ').replace(/\s+/g,' '), value);
  assert.equal(longWordLines.join(''), longWord);
});


test('draw-time PDF guard keeps both columns separated and inside page bounds', async () => {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const { wrapPdfText, drawPdfColumnChunk } = await import('../netlify/functions/shared/pdf-layout.mjs');
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const labelText = 'Requested loan amount — customer stated';
  const valueText = ('Customer provided a long explanation of income, obligations, and repayment sources. ').repeat(8);
  const labelLines = wrapPdfText(labelText, bold, 8, 190);
  const valueLines = wrapPdfText(valueText, regular, 8.5, 299);
  const calls = [];
  const page = { drawText: (text, options) => calls.push({ text, ...options }) };
  const layout = {
    page, labelLines, valueLines,
    labelX: 46, valueX: 250, labelWidth: 190, valueWidth: 299,
    pageWidth: 595.28, baselineY: 700, lineHeight: 11,
    labelFont: bold, valueFont: regular, labelSize: 8, valueSize: 8.5,
    labelColor: {}, valueColor: {}, rowPadding: 4, minRowHeight: 16,
  };
  const rowHeight = drawPdfColumnChunk(layout);
  const labelCalls = calls.filter(call => call.x === 46);
  const valueCalls = calls.filter(call => call.x === 250);
  assert.equal(labelCalls.length, labelLines.length);
  assert.equal(valueCalls.length, valueLines.length);
  assert.ok(46 + 190 <= 250);
  assert.ok(250 + 299 <= 595.28);
  for (const call of labelCalls) assert.ok(bold.widthOfTextAtSize(call.text, 8) <= 190);
  for (const call of valueCalls) assert.ok(regular.widthOfTextAtSize(call.text, 8.5) <= 299);
  for (let index = 0; index < Math.min(labelCalls.length, valueCalls.length); index++) {
    assert.equal(labelCalls[index].y, valueCalls[index].y, 'both columns must share the same row baseline');
  }
  assert.equal(rowHeight, Math.max(16, Math.max(labelLines.length, valueLines.length) * 11 + 4));
  assert.throws(() => drawPdfColumnChunk({ ...layout, valueX: 220 }), /overlap or exceed/);
  assert.throws(() => drawPdfColumnChunk({ ...layout, valueWidth: 400 }), /overlap or exceed/);
  assert.throws(() => drawPdfColumnChunk({ ...layout, labelWidth: 80 }), /label text exceeds/);
});

test('standalone and combined renderers both use the draw-time PDF geometry guard', async () => {
  const [standalone, combined] = await Promise.all([
    readFile(new URL('../netlify/functions/generate-loan-televerification-pdf.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../netlify/functions/build-final-customer-file-background.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(standalone, /drawPdfColumnChunk\(/);
  assert.match(combined, /drawPdfColumnChunk\(/);
  assert.match(standalone, /valueX: MARGIN \+ labelWidth \+ columnGap/);
  assert.match(combined, /valueX,/);
});


test('actual multi-page PDF can be generated and reopened with long loan answers', async () => {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const { wrapPdfText, paginatePdfColumns, drawPdfColumnChunk } = await import('../netlify/functions/shared/pdf-layout.mjs');
  const sourcePdf = await PDFDocument.create();
  const regular = await sourcePdf.embedFont(StandardFonts.Helvetica);
  const bold = await sourcePdf.embedFont(StandardFonts.HelveticaBold);
  const labelText = 'Customer explanation and special instructions';
  const valueText = ('Customer explained the repayment source, current obligations, and requested tenure in detail. ').repeat(100);
  const labelLines = wrapPdfText(labelText, bold, 8.5, 190);
  const valueLines = wrapPdfText(valueText, regular, 8.5, 299);
  const chunks = paginatePdfColumns(labelLines, valueLines, 55);
  assert.ok(chunks.length > 1);

  for (const [index, chunk] of chunks.entries()) {
    const page = sourcePdf.addPage([595.28, 841.89]);
    page.drawText(index === 0 ? 'LOAN APPLICATION' : 'LOAN APPLICATION (CONTINUED)', {
      x: 46, y: 780, font: bold, size: 12, color: rgb(0.05, 0.17, 0.30),
    });
    drawPdfColumnChunk({
      page,
      labelLines: chunk.labelLines,
      valueLines: chunk.valueLines,
      labelX: 46,
      valueX: 250,
      labelWidth: 190,
      valueWidth: 299,
      pageWidth: 595.28,
      baselineY: 730,
      lineHeight: 11,
      labelFont: bold,
      valueFont: regular,
      labelSize: 8,
      valueSize: 8.5,
      labelColor: rgb(0.39, 0.44, 0.51),
      valueColor: rgb(0.13, 0.16, 0.20),
      minRowHeight: 16,
      rowPadding: 4,
    });
  }

  const bytes = await sourcePdf.save();
  assert.ok(bytes.byteLength > 1000);
  const reopened = await PDFDocument.load(bytes);
  assert.equal(reopened.getPageCount(), chunks.length);
  for (const page of reopened.getPages()) {
    assert.equal(page.getWidth(), 595.28);
    assert.equal(page.getHeight(), 841.89);
  }
});
