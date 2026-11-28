import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';
import { randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser } from './shared/auth.mjs';
import { getObjectBytes, putObject, deleteObject } from './shared/r2.mjs';
import { reserveGeneratedFile, finalizeGeneratedFile } from './shared/storage-usage.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson } from './shared/http.mjs';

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
  const words = safePdfText(text ?? '').split(/\s+/); let line=''; let cursorY=y;
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(test,size) > maxWidth && line) {
      page.drawText(line,{x,y:cursorY,font,size,color}); cursorY-=lineHeight; line=word;
    } else line=test;
  }
  if (line) page.drawText(line,{x,y:cursorY,font,size,color});
  return cursorY-lineHeight;
}
function addSectionTitle(pdf, title, font) {
  const page = pdf.addPage([PAGE_W,PAGE_H]);
  page.drawText(title,{x:MARGIN,y:PAGE_H-58,font,size:18,color:rgb(0.07,0.18,0.32)});
  drawLine(page,PAGE_H-72);
  return page;
}
async function generate(leadId, jobId, actor) {
  const leadRef = db.collection('leads').doc(leadId);
  const [leadSnap, docsSnap, imagesSnap, verSnap] = await Promise.all([
    leadRef.get(), leadRef.collection('documents').orderBy('uploadedAt','asc').get(),
    leadRef.collection('visitImages').orderBy('uploadedAt','asc').get(),
    leadRef.collection('verifications').orderBy('createdAt','desc').limit(1).get(),
  ]);
  if (!leadSnap.exists) throw new Error('Lead not found.');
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
  if (!images.length) addWrapped(page,'No admin visit photographs have been uploaded for this lead.',MARGIN,y,PAGE_W-2*MARGIN,regular,10);
  for (const imageMeta of images) {
    try {
      const imageBytes=await getObjectBytes(imageMeta.objectKey);
      const embedded=imageMeta.contentType==='image/jpeg'?await pdf.embedJpg(imageBytes):await pdf.embedPng(imageBytes);
      page=pdf.addPage([PAGE_W,PAGE_H]);
      page.drawText(safePdfText(`VISIT IMAGE — ${imageMeta.fileName}`),{x:MARGIN,y:PAGE_H-42,font:bold,size:11,color:rgb(0.07,0.18,0.32)});
      if (imageMeta.description) addWrapped(page,imageMeta.description,MARGIN,PAGE_H-60,PAGE_W-2*MARGIN,regular,9,12,muted);
      const maxW=PAGE_W-2*MARGIN,maxH=PAGE_H-130,scale=Math.min(maxW/embedded.width,maxH/embedded.height,1);
      page.drawImage(embedded,{x:(PAGE_W-embedded.width*scale)/2,y:(PAGE_H-embedded.height*scale)/2-15,width:embedded.width*scale,height:embedded.height*scale});
    } catch(error) { notEmbedded.push(`${imageMeta.fileName} (visit photo could not embed: ${String(error.message||'file error').slice(0,100)})`); }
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
  const metadata={fileId,leadId,objectKey,fileName:`${leadId}-Final-Customer-File.pdf`,contentType:'application/pdf',size:bytes.length,createdByUid:actor.uid,createdAt:FieldValue.serverTimestamp(),documentsIncluded:docs.length,visitImagesIncluded:images.length,verificationIncluded:Boolean(latestVerification),unsupportedDocuments:notEmbedded};
  await leadRef.collection('generatedFiles').doc(fileId).set(metadata);
  await db.collection('fileJobs').doc(jobId).set({status:'completed',fileId,leadId,completedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()},{merge:true});
}

export default async (request) => {
  const body=await request.json().catch(()=>null);
  const jobId=String(body?.jobId||''); const leadId=String(body?.leadId||'');
  try {
    if (!/^[a-f0-9-]{30,40}$/i.test(jobId)) throw new Error('Invalid PDF job ID.');
    const user=await requireUser(request,['admin']);
    await rateLimit(user, 'generate-final-file', 5, 60 * 60 * 1000);
    const {lead}=await getLeadForUser(user,leadId);
    await db.collection('fileJobs').doc(jobId).set({jobId,leadId,status:'processing',createdByUid:user.uid,createdAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()},{merge:true});
    await generate(leadId,jobId,user);
  } catch(error) {
    console.error('build-final-customer-file-background',error);
    if (jobId) await db.collection('fileJobs').doc(jobId).set({jobId,leadId,status:'failed',errorMessage:String(error.message||'PDF generation failed').slice(0,500),updatedAt:FieldValue.serverTimestamp()},{merge:true}).catch(()=>{});
  }
};
