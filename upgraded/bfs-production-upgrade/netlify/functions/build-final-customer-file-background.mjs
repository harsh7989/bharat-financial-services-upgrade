import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';
import { randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { wrapPdfText, paginatePdfColumns, drawPdfColumnChunk } from './shared/pdf-layout.mjs';
import { requireUser, getLeadForUser } from './shared/auth.mjs';
import { requireAdminUser } from './shared/access-control.mjs';
import { getObjectBytes, putObject, deleteObject } from './shared/r2.mjs';
import { reserveGeneratedFile, finalizeGeneratedFile } from './shared/storage-usage.mjs';
import { rateLimit } from './shared/rate-limit.mjs';

export const config = { background: true };
const PAGE_W = 595.28; const PAGE_H = 841.89; const MARGIN = 46;
function safePdfText(value) { return String(value ?? '').replace(/₹/g, 'INR ').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/[^\u0000-\u00FF]/g, '?'); }
function drawLine(page, y, color = rgb(0.82,0.85,0.89)) { page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W-MARGIN, y }, thickness: 0.7, color }); }
function fitText(text, font, size, maxWidth) {
  const s = safePdfText(text || '-').replace(/[\r\n]+/g,' ').slice(0,240);
  while (font.widthOfTextAtSize(s, size) > maxWidth && s.length > 4) return fitText(s.slice(0,-4)+'…',font,size,maxWidth);
  return s;
}
function addWrapped(page, text, x, y, maxWidth, font, size, lineHeight=14, color=rgb(0.16,0.19,0.24)) {
  const lines = wrapPdfText(safePdfText(text ?? ''), font, size, maxWidth);
  let cursorY = y;
  for (const line of lines) {
    page.drawText(line,{x,y:cursorY,font,size,color});
    cursorY -= lineHeight;
  }
  return cursorY;
}
function addSectionTitle(pdf, title, font) {
  const page = pdf.addPage([PAGE_W,PAGE_H]);
  page.drawText(title,{x:MARGIN,y:PAGE_H-58,font,size:18,color:rgb(0.07,0.18,0.32)});
  drawLine(page,PAGE_H-72);
  return page;
}

const MAX_REQUEST_BODY_BYTES = 16 * 1024;
const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function readJsonBodyLimited(request) {
  const contentLength = request.headers.get('content-length');
  if (contentLength && Number.isFinite(Number(contentLength)) &&
      Number(contentLength) > MAX_REQUEST_BODY_BYTES) {
    throw Object.assign(new Error('Request body is too large.'), { status: 413 });
  }

  const reader = request.body?.getReader();
  if (!reader) {
    throw Object.assign(new Error('Invalid request body.'), { status: 400 });
  }

  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      totalBytes += value.byteLength;
      if (totalBytes > MAX_REQUEST_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw Object.assign(new Error('Request body is too large.'), { status: 413 });
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid request body.'), { status: 400 });
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('Invalid request body.'), { status: 400 });
  }

  return body;
}

async function createOrVerifyJob(jobRef, jobId, leadId, user, options) {
  let shouldGenerate = false;

  await db.runTransaction(async tx => {
    const snap = await tx.get(jobRef);

    if (snap.exists) {
      const existing = snap.data();

      // Never allow another admin, or another lead, to claim this job ID.
      if (existing.createdByUid !== user.uid || existing.leadId !== leadId ||
          Boolean(existing.includeLoanTeleverification) !== Boolean(options.includeLoanTeleverification)) {
        throw Object.assign(
          new Error('This PDF job ID is already in use. Please start again.'),
          { status: 409 }
        );
      }

      // A duplicate request for an active or completed job must not run twice.
      if (existing.status === 'processing' || existing.status === 'completed') {
        return;
      }

      // Permit the same owner to retry a previously failed job.
      tx.update(jobRef, {
        jobId,
        leadId,
        status: 'processing',
        createdByUid: user.uid,
        includeLoanTeleverification: Boolean(options.includeLoanTeleverification),
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else {
      // Atomic create: another admin cannot overwrite this document.
      tx.create(jobRef, {
        jobId,
        leadId,
        status: 'processing',
        createdByUid: user.uid,
        includeLoanTeleverification: Boolean(options.includeLoanTeleverification),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    shouldGenerate = true;
  });

  return shouldGenerate;
}

function userFriendlyJobError(error) {
  const status = Number(error?.status || 0);

  // Preserve useful client errors, especially the rate-limit message.
  if (status >= 400 && status < 500) {
    return String(error.message || 'PDF generation failed.').slice(0, 500);
  }

  return 'PDF generation failed. Please try again.';
}

async function markOwnedJobFailed(jobRef, user, leadId, error) {
  const errorMessage = userFriendlyJobError(error);

  await db.runTransaction(async tx => {
    const snap = await tx.get(jobRef);
    if (!snap.exists) return;

    const existing = snap.data();

    // Recheck ownership before writing the failure state.
    if (existing.createdByUid !== user.uid || existing.leadId !== leadId) {
      return;
    }

    tx.update(jobRef, {
      status: 'failed',
      createdByUid: user.uid,
      leadId,
      errorMessage,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}


function addLoanTeleverificationSection(pdf, current, bold, regular, muted) {
  let page = addSectionTitle(pdf, 'LOAN APPLICATION', bold);
  let y = PAGE_H - 108;
  const left = MARGIN;
  const labelWidth = 190;
  const columnGap = 14;
  const valueX = left + labelWidth + columnGap;
  const valueWidth = PAGE_W - MARGIN - valueX;

  function newContinuationPage() {
    page = addSectionTitle(pdf, 'LOAN APPLICATION (CONTINUED)', bold);
    y = PAGE_H - 108;
  }
  function section(title) {
    if (y < 88) newContinuationPage();
    page.drawRectangle({ x: MARGIN, y: y - 5, width: PAGE_W - 2*MARGIN, height: 19, color: rgb(0.91,0.94,0.97) });
    page.drawText(safePdfText(title.toUpperCase()), { x: MARGIN + 6, y: y + 1, font: bold, size: 9, color: rgb(0.07,0.18,0.32) });
    y -= 28;
  }
  function row(label, value) {
    if (value === undefined || value === null || value === '') return;
    const labelText = safePdfText(label).replace(/[\r\n]+/g, ' ');
    const valueText = safePdfText(value).replace(/[\r\n]+/g, ' ');
    const labelLines = wrapPdfText(labelText, bold, 8, labelWidth);
    const valueLines = wrapPdfText(valueText, regular, 8.5, valueWidth);
    const freshPageLines = Math.floor((PAGE_H - 108 - MARGIN - 5) / 11);
    const pageChunks = paginatePdfColumns(labelLines, valueLines, freshPageLines);
    const availableLines = Math.max(0, Math.floor((y - MARGIN - 5) / 11));

    if (pageChunks.length > 1 || pageChunks[0].lineCount > availableLines) newContinuationPage();

    pageChunks.forEach((chunk, chunkIndex) => {
      if (chunkIndex > 0) newContinuationPage();
      const rowHeight = drawPdfColumnChunk({
        page,
        labelLines: chunk.labelLines,
        valueLines: chunk.valueLines,
        labelX: left,
        valueX,
        labelWidth,
        valueWidth,
        pageWidth: PAGE_W,
        baselineY: y,
        lineHeight: 11,
        labelFont: bold,
        valueFont: regular,
        labelSize: 8,
        valueSize: 8.5,
        labelColor: muted,
        valueColor: rgb(0.13,0.16,0.2),
        minRowHeight: 16,
        rowPadding: 4,
      });
      y -= rowHeight;
    });
  }
  const money = value => value === null || value === undefined || value === '' ? '' : 'INR ' + Number(value).toLocaleString('en-IN');
  const date = value => {
    if (!value) return '';
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata'});
  };
  if (!current) {
    row('Form status', 'No structured telephone verification form has been saved for this lead.');
    return;
  }
  const form = current.form || {};
  const source = current.sourceSnapshot || {};
  const verifier = current.verifier || {};
  section('Sourcing and form reference');
  row('Form reference', source.formReference);
  row('Lead reference', current.leadId);
  row('Source type', source.sourceType);
  row('Programme', source.programme);
  row('Sub-source', source.subSourceType);
  row('Sourcing representative', source.submitterName);
  row('Agent code', source.agentCode || 'Not applicable for BFS-created lead');
  row('Login date (IST)', source.loginDate);
  row('Form revision / status', String(current.revision || '') + ' / ' + String(current.formStatus || ''));

  section('Applicant and contact');
  const a = form.applicant || {}, contact = form.contact || {}, address = form.address || {};
  row('Applicant name',a.name); row('Father / spouse name',a.fatherOrSpouseName); row('Mother name',a.motherName);
  row('Date of birth',date(a.dateOfBirth)); row('Gender',a.gender); row('Dependants',a.dependents);
  row('Marital status',a.maritalStatus); row('Residence type',a.residenceType);
  row('Primary mobile',contact.primaryMobile); row('Alternate mobile',contact.alternateMobile); row('Email',contact.email);
  row('Address',address.line1); row('Landmark',address.landmark); row('PIN / city / district / state',[address.pinCode,address.city,address.district,address.state].filter(Boolean).join(' / '));
  row('Years at address / city',[address.yearsCurrentAddress,address.yearsCurrentCity].filter(value=>value!==null&&value!==undefined&&value!=='').join(' / '));

  section('Employment and income');
  const e = form.employment || {};
  row('Occupation type',e.type); row('Organisation / business',e.organisation); row('Organisation type',e.organisationType);
  row('Office / business address',e.officeAddress); row('Official phone / email',[e.officialPhone,e.officialEmail].filter(Boolean).join(' / '));
  row('Designation',e.designation); row('Nature of work / business',e.natureOfWork); row('Industry type',e.industryType);
  row('Total experience / current tenure (years)',[e.totalExperienceYears,e.currentTenureYears].filter(value=>value!==null&&value!==undefined&&value!=='').join(' / '));
  row('Net monthly income',money(e.netMonthlyIncome)); row('Last year ITR amount',money(e.lastYearItrAmount));

  section('Loan request and product details');
  const loan = form.loan || {}, detail = loan.productDetails || {};
  row('Loan product',loan.product); row('Scheme',loan.schemeName); row('Requested amount — customer stated',money(loan.requestedAmount));
  row('Offered / discussed amount — indicative only',money(loan.offeredAmount));
  row('Offered / discussed tenure (months)',loan.offeredTenureMonths);
  row('Requested tenure (months)',loan.requestedTenureMonths); row('Purpose',loan.purpose);
  row('Estimated EMI (indicative)',money(loan.estimatedEmi)); row('Repayment mode',loan.repaymentMode);
  for (const [key,label] of [
    ['propertyPurpose','Property purpose'],['propertyType','Property type'],['propertyAddress','Property address'],
    ['propertyValue','Property value'],['ownContribution','Own contribution'],['sellerOrBuilder','Seller / builder'],
    ['existingPropertyLoan','Existing property loan'],['vehicleMake','Vehicle make'],['vehicleModel','Vehicle model'],
    ['vehicleVariant','Vehicle variant'],['vehicleYear','Vehicle year'],['vehicleRegistrationLast4','Vehicle registration (last four)'],
    ['dealerName','Dealer'],['onRoadPrice','On-road price'],['downPayment','Down payment'],
    ['usedVehicleValuation','Used vehicle valuation'],['sellerName','Seller'],
  ]) {
    const value = ['propertyValue','ownContribution','onRoadPrice','downPayment','usedVehicleValuation'].includes(key) ? money(detail[key]) : detail[key];
    row(label,value);
  }

  section('Bank, KYC and document checklist');
  const bank = form.bank || {}, kyc = form.kyc || {};
  row('Bank / branch', [bank.bankName,bank.branchName].filter(Boolean).join(' / ')); row('IFSC',bank.ifsc);
  row('Account holder',bank.accountHolderName); row('Bank account (last four only)',bank.accountLast4);
  row('PAN (last four only)',kyc.panLast4); row('Identity proof type',kyc.identityProofType); row('Identity number (last four only)',kyc.identityNumberLast4);
  row('Documents stated as received',(form.documentsProvided||[]).join(', '));
  if (Array.isArray(form.references)) form.references.forEach((item,index)=>row('Reference '+(index+1),[item.name,item.relationship,item.contactLast4?'last four '+item.contactLast4:''].filter(Boolean).join(' / ')));
  if (form.nominee?.name) row('Nominee',[form.nominee.name,form.nominee.relationship,form.nominee.gender,form.nominee.contactLast4?'last four '+form.nominee.contactLast4:''].filter(Boolean).join(' / '));

  section('Telephone call outcome');
  const call = form.call || {};
  row('Call outcome',call.outcome); row('Language',call.language);
  row('Customer consented to continue verification',call.customerConsent===true?'Yes':call.customerConsent===false?'No':'Not recorded');
  row('Customer confirmed details read back',call.customerConfirmed===true?'Yes':call.customerConfirmed===false?'No':'Not recorded');
  row('Callback date',date(call.callbackAt)); row('Remarks',call.remarks);
  row('Verified by',verifier.name || verifier.email); row('Verifier role',verifier.role);

  const post = form.postSanction || {};
  if (Object.values(post).some(value=>value!==''&&value!==null&&value!==undefined)) {
    section('Lender-reported sanction and disbursement');
    row('Approved / sanctioned amount',money(post.approvedAmount)); row('Approved tenure (months)',post.approvedTenureMonths);
    row('Processing fees',money(post.processingFees)); row('Other charges',money(post.otherCharges));
    row('Insurance amount',money(post.insuranceAmount)); row('Actually disbursed amount',money(post.disbursedAmount));
    row('Disbursement date',date(post.disbursementDate)); row('Lender loan account (last four)',post.lenderLoanAccountLast4);
    row('Outcome reported by',post.reportedBy);
  }
  y -= 8;
  addWrapped(page,'Internal BFS customer-information and telephone-verification record only. Not a lender-issued sanction letter, KFS, agreement or guarantee of approval. Sanction and disbursement values are recorded as lender-reported outcomes.',MARGIN,y,PAGE_W-2*MARGIN,regular,8,11,muted);
}

async function generate(leadId, jobId, actor, options = {}) {
  const leadRef = db.collection('leads').doc(leadId);
  const [leadSnap, docsSnap, imagesSnap, verSnap, televerificationSnap] = await Promise.all([
    leadRef.get(), leadRef.collection('documents').orderBy('uploadedAt','asc').get(),
    leadRef.collection('visitImages').orderBy('uploadedAt','asc').get(),
    leadRef.collection('verifications').orderBy('createdAt','desc').limit(1).get(),
    options.includeLoanTeleverification
      ? leadRef.collection('loanTeleverification').doc('current').get()
      : Promise.resolve(null),
  ]);
  if (!leadSnap.exists) throw new Error('Lead not found.');
  if (options.includeLoanTeleverification &&
      (!televerificationSnap?.exists || televerificationSnap.data()?.formStatus !== 'completed')) {
    throw Object.assign(new Error('Complete and save the structured loan tele-verification form before including it in the final customer PDF.'), { status: 409 });
  }
  const lead = leadSnap.data();
  const docs = docsSnap.docs.map(d=>({id:d.id,...d.data()}));
  const images = imagesSnap.docs.map(d=>({id:d.id,...d.data()}));
  const latestVerification = verSnap.empty ? null : {id:verSnap.docs[0].id,...verSnap.docs[0].data()};
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const muted = rgb(0.37,0.42,0.49);
  let page = pdf.addPage([PAGE_W,PAGE_H]);
  page.drawRectangle({x:0,y:PAGE_H-150,width:PAGE_W,height:150,color:rgb(0.05,0.17,0.30)});
  page.drawText(safePdfText('BHARAT FINANCIAL SERVICES'),{x:MARGIN,y:PAGE_H-66,font:bold,size:20,color:rgb(1,1,1)});
  page.drawText(safePdfText('FINAL CUSTOMER FILE'),{x:MARGIN,y:PAGE_H-100,font:bold,size:12,color:rgb(0.75,0.87,0.96)});
  page.drawText(safePdfText(`Lead ID: ${leadId}`),{x:MARGIN,y:PAGE_H-190,font:bold,size:14,color:rgb(0.07,0.18,0.32)});
  page.drawText(safePdfText(`Generated: ${new Date().toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} (IST)`),{x:MARGIN,y:PAGE_H-212,font:regular,size:9,color:muted});
  drawLine(page,PAGE_H-233);
  const details = [
    ['Customer name',lead.name],['Mobile number',lead.mobile],['Alternate number',lead.alt],
    ['Loan type',lead.loan],['Loan amount',`₹${Number(lead.amount||0).toLocaleString('en-IN')}`],
    ['City / State',`${lead.city||''}, ${lead.state||''}`],['Employment',lead.employment],
    ['Monthly income',lead.income?`INR ${Number(lead.income).toLocaleString('en-IN')}`:'Not provided'],
    ['Lead status',lead.status],['Submitted by',lead.submittedBy],['Customer remarks',lead.remarks||'None'],
  ];
  let y=PAGE_H-264;
  for (const [label,value] of details) {
    page.drawText(safePdfText(label),{x:MARGIN,y,font:bold,size:9,color:muted});
    y=addWrapped(page,value||'Not provided',205,y,335,regular,10,13);
    y-=5;
    if (y<90) { page=pdf.addPage([PAGE_W,PAGE_H]); y=PAGE_H-58; }
  }
  if (options.includeLoanTeleverification) {
    addLoanTeleverificationSection(pdf, televerificationSnap?.exists ? televerificationSnap.data() : null, bold, regular, muted);
  }
  // Document index includes unsupported/missing entries rather than silently omitting them.
  page=addSectionTitle(pdf,'DOCUMENT INDEX',bold); y=PAGE_H-105;
  if (!docs.length) { y=addWrapped(page,'No customer documents have been uploaded for this lead.',MARGIN,y,PAGE_W-2*MARGIN,regular,10); }
  const unsupported=[];
  for (let i=0;i<docs.length;i++) {
    const d=docs[i];
    const label=`${i+1}. ${d.category||'Document'} — ${d.fileName} (${Math.max(1,Math.round((d.size||0)/1024))} KB)`;
    y=addWrapped(page,label,MARGIN,y,PAGE_W-2*MARGIN,regular,9,12);
    if (!['application/pdf','image/jpeg','image/png'].includes(d.contentType)) unsupported.push(d.fileName);
    if (y<65) { page=pdf.addPage([PAGE_W,PAGE_H]); y=PAGE_H-58; }
  }
  if (unsupported.length) {
    y-=8; y=addWrapped(page,`Not embedded in this PDF (original files remain separately downloadable): ${unsupported.join(', ')}`,MARGIN,y,PAGE_W-2*MARGIN,bold,8,11,rgb(0.65,0.25,0.12));
  }
  const notEmbedded = docs.filter(d=>!['application/pdf','image/jpeg','image/png'].includes(d.contentType)).map(d=>`${d.fileName} (format not embedded; original download retained)`);
  for (const d of docs) {
    if (!['application/pdf','image/jpeg','image/png'].includes(d.contentType)) continue;
    try {
      const fileBytes=await getObjectBytes(d.objectKey);
      if (d.contentType==='application/pdf') {
        const source=await PDFDocument.load(fileBytes,{ignoreEncryption:false});
        const copied=await pdf.copyPages(source,source.getPageIndices());
        copied.forEach(p=>pdf.addPage(p));
      } else {
        const embedded=d.contentType==='image/jpeg'?await pdf.embedJpg(fileBytes):await pdf.embedPng(fileBytes);
        const p=pdf.addPage([PAGE_W,PAGE_H]);
        p.drawText(safePdfText(`${d.category||'Customer document'} — ${d.fileName}`),{x:MARGIN,y:PAGE_H-42,font:bold,size:11,color:rgb(0.07,0.18,0.32)});
        const maxW=PAGE_W-2*MARGIN,maxH=PAGE_H-110,scale=Math.min(maxW/embedded.width,maxH/embedded.height,1);
        p.drawImage(embedded,{x:(PAGE_W-embedded.width*scale)/2,y:(PAGE_H-embedded.height*scale)/2-15,width:embedded.width*scale,height:embedded.height*scale});
      }
    } catch(error) { notEmbedded.push(`${d.fileName} (could not embed: ${String(error.message||'file error').slice(0,100)})`); }
  }
  page=addSectionTitle(pdf,'TELEPHONE VERIFICATION',bold); y=PAGE_H-108;
  if (!latestVerification) {
    addWrapped(page,'No telephone verification record is available for this lead.',MARGIN,y,PAGE_W-2*MARGIN,regular,10);
  } else {
    page.drawText(safePdfText(`Result: ${latestVerification.status||'Pending'}`),{x:MARGIN,y,font:bold,size:11,color:rgb(0.07,0.18,0.32)}); y-=24;
    page.drawText(safePdfText(`Verified by: ${latestVerification.callerEmail||latestVerification.callerUid||'Admin'}`),{x:MARGIN,y,font:regular,size:9,color:muted}); y-=20;
    const questionIds=[...new Set((latestVerification.answers||[]).map(a=>a.questionId))];
    const qSnaps=await Promise.all(questionIds.map(id=>db.collection('verificationQuestions').doc(id).get()));
    const labels=new Map(qSnaps.filter(s=>s.exists).map(s=>[s.id,s.data().label||s.id]));
    for (const answer of latestVerification.answers||[]) {
      y=addWrapped(page,`${answer.questionLabel||labels.get(answer.questionId)||answer.questionId}: ${answer.answer}${answer.remarks?` — ${answer.remarks}`:''}`,MARGIN,y,PAGE_W-2*MARGIN,regular,9,12);
      if (y<70) { page=pdf.addPage([PAGE_W,PAGE_H]); y=PAGE_H-58; }
    }
    if (latestVerification.remarks) { y-=10; addWrapped(page,`Additional remarks: ${latestVerification.remarks}`,MARGIN,y,PAGE_W-2*MARGIN,regular,9,12); }
  }
  page=addSectionTitle(pdf,'ADMIN VISIT PHOTOGRAPHS',bold); y=PAGE_H-105;
  if (!images.length) {
    addWrapped(page,'No admin visit photographs have been uploaded for this lead.',MARGIN,y,PAGE_W-2*MARGIN,regular,10);
  }
  let visitY = y;
  let visitPageNumber = 1;
  const visitMaxWidth = PAGE_W - 2*MARGIN;
  function wrappedLineCount(value, font, size, maxWidth) {
    const words = safePdfText(value).split(/\s+/);
    let line = '';
    let count = 0;
    for (const word of words) {
      const candidate = line ? line + ' ' + word : word;
      if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) {
        count += 1;
        line = word;
      } else line = candidate;
    }
    if (line) count += 1;
    return Math.max(1, count);
  }
  for (const imageMeta of images) {
    try {
      const imageBytes=await getObjectBytes(imageMeta.objectKey);
      const embedded=imageMeta.contentType==='image/jpeg'?await pdf.embedJpg(imageBytes):await pdf.embedPng(imageBytes);
      const captionLines = imageMeta.description
        ? wrappedLineCount(imageMeta.description, regular, 9, visitMaxWidth)
        : 0;
      const captionHeight = captionLines ? captionLines * 12 + 8 : 0;
      let availableForImage = visitY - MARGIN - captionHeight - 18;

      if (availableForImage < 135) {
        page=pdf.addPage([PAGE_W,PAGE_H]);
        visitPageNumber += 1;
        page.drawText(`ADMIN VISIT PHOTOGRAPHS — CONTINUED (${visitPageNumber})`,{x:MARGIN,y:PAGE_H-42,font:bold,size:11,color:rgb(0.07,0.18,0.32)});
        drawLine(page,PAGE_H-54);
        visitY=PAGE_H-78;
        availableForImage=visitY-MARGIN-captionHeight-18;
      }

      if (imageMeta.description) {
        visitY=addWrapped(page,imageMeta.description,MARGIN,visitY,visitMaxWidth,regular,9,12,muted)-8;
      }
      const maxH=Math.max(120,visitY-MARGIN-12);
      const scale=Math.min(visitMaxWidth/embedded.width,maxH/embedded.height,1);
      const imageWidth=embedded.width*scale;
      const imageHeight=embedded.height*scale;
      page.drawImage(embedded,{x:(PAGE_W-imageWidth)/2,y:visitY-imageHeight,width:imageWidth,height:imageHeight});
      visitY-=imageHeight+18;
    } catch(error) {
      notEmbedded.push(`${imageMeta.fileName} (visit photo could not embed: ${String(error.message||'file error').slice(0,100)})`);
    }
  }
  if (notEmbedded.length) {
    page=addSectionTitle(pdf,'FILES NOT EMBEDDED',bold); y=PAGE_H-105;
    addWrapped(page,'The following originals remain stored separately and available for authorized download. They were not embedded in this generated PDF:',MARGIN,y,PAGE_W-2*MARGIN,regular,9,12); y-=42;
    for (const item of notEmbedded) { y=addWrapped(page,`• ${item}`,MARGIN,y,PAGE_W-2*MARGIN,regular,9,12); if(y<65){page=pdf.addPage([PAGE_W,PAGE_H]);y=PAGE_H-58;} }
  }
  const bytes=await pdf.save({useObjectStreams:true});
  const fileId=randomUUID();
  const objectKey=`private/leads/${leadId}/generated/${fileId}.pdf`;
  await reserveGeneratedFile(bytes.length);
  try { await putObject(objectKey,Buffer.from(bytes),'application/pdf'); await finalizeGeneratedFile(bytes.length,true); }
  catch(error) { await deleteObject(objectKey).catch(()=>{}); await finalizeGeneratedFile(bytes.length,false).catch(()=>{}); throw error; }
  const metadata={fileId,leadId,objectKey,fileName:`${leadId}-Final-Customer-File.pdf`,contentType:'application/pdf',size:bytes.length,createdByUid:actor.uid,createdAt:FieldValue.serverTimestamp(),documentsIncluded:docs.length,visitImagesIncluded:images.length,verificationIncluded:Boolean(latestVerification),loanTeleverificationIncluded:Boolean(options.includeLoanTeleverification),loanTeleverificationRevision:options.includeLoanTeleverification?(televerificationSnap?.data()?.revision||null):null,unsupportedDocuments:notEmbedded};
  await leadRef.collection('generatedFiles').doc(fileId).set(metadata);
  await db.collection('fileJobs').doc(jobId).set({status:'completed',fileId,leadId,completedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()},{merge:true});
}

export default async (request) => {
  let user;

  // Authentication is deliberately the first operation.
  // Unauthenticated and non-admin requests must never write to Firestore.
  try {
    user = await requireAdminUser(request, requireUser);
  } catch (error) {
    console.error('build-final-customer-file-background authentication failed', error);
    return;
  }

  let jobId = '';
  let leadId = '';
  let jobRef = null;
  let ownsJob = false;

  try {
    const body = await readJsonBodyLimited(request);

    jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
    leadId = typeof body.leadId === 'string' ? body.leadId.trim() : '';
    if (body.includeLoanTeleverification !== undefined && typeof body.includeLoanTeleverification !== 'boolean') {
      throw Object.assign(new Error('Invalid tele-verification PDF option.'), { status: 400 });
    }
    const options = { includeLoanTeleverification: body.includeLoanTeleverification === true };

    if (jobId.length !== 36 || !JOB_ID_PATTERN.test(jobId)) {
      throw Object.assign(new Error('Invalid PDF job ID.'), { status: 400 });
    }

    // Validate the lead and admin access before creating a job document.
    await getLeadForUser(user, leadId);

    jobRef = db.collection('fileJobs').doc(jobId);

    // Creates processing atomically, or verifies that an existing job
    // belongs to this same admin and lead.
    const shouldGenerate = await createOrVerifyJob(jobRef, jobId, leadId, user, options);
    ownsJob = true;

    if (!shouldGenerate) return;

    // The owned processing record now exists, so errors such as HTTP 429
    // can be shown through file-job-status.
    await rateLimit(user, 'generate-final-file', 5, 60 * 60 * 1000);
    await generate(leadId, jobId, user, options);
  } catch (error) {
    console.error('build-final-customer-file-background', error);

    // Never create or overwrite a failure record unless this invocation
    // successfully established ownership of the job.
    if (ownsJob && jobRef) {
      try {
        await markOwnedJobFailed(jobRef, user, leadId, error);
      } catch (writeError) {
        console.error('build-final-customer-file-background failed to record job error', writeError);
      }
    }
  }
};
