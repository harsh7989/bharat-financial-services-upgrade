import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assertStaffInvitationEmailConfigured,buildStaffInvitationEmailPayload,sendStaffInvitationEmail} from '../netlify/functions/shared/staff-invitations.mjs';
const env={BREVO_API_KEY:'test-brevo-key',MAIL_FROM:'no-reply@bharatfinance.capital',MAIL_FROM_NAME:'Bharat Financial Services'};
const links={verificationLink:'https://example.firebaseapp.com/action?mode=verifyEmail&oobCode=verify-test',passwordSetupLink:'https://example.firebaseapp.com/action?mode=resetPassword&oobCode=reset-test'};

test('staff invitation mail requires Brevo credentials and a verified sender email',()=>{
  assert.throws(()=>assertStaffInvitationEmailConfigured({}),e=>e.status===503);
  assert.throws(()=>assertStaffInvitationEmailConfigured({...env,MAIL_FROM:'bad'}),e=>e.status===503);
  assert.equal(assertStaffInvitationEmailConfigured(env).senderEmail,env.MAIL_FROM);
});
test('new staff email includes password setup and verification links for one recipient only',()=>{
  const p=buildStaffInvitationEmailPayload({recipientEmail:'new.employee@example.com',recipientName:'<New Employee>',roleName:'Verification Officer',...links},assertStaffInvitationEmailConfigured(env));
  assert.deepEqual(p.to,[{email:'new.employee@example.com',name:'<New Employee>'}]);
  assert.match(p.htmlContent,/&lt;New Employee&gt;/);assert.match(p.htmlContent,/Set or reset your password/);assert.match(p.htmlContent,/Verify your work email/);
  assert.match(p.textContent,/oobCode=verify-test/);assert.match(p.textContent,/Set or reset your password if needed/);assert.match(p.textContent,/oobCode=reset-test/);assert.equal(p.bcc,undefined);assert.equal(p.cc,undefined);
});
test('existing unverified Firebase users receive verification without password reset link',()=>{
  const p=buildStaffInvitationEmailPayload({recipientEmail:'existing@example.com',recipientName:'Existing',roleName:'Auditor',verificationLink:links.verificationLink},assertStaffInvitationEmailConfigured(env));
  assert.match(p.htmlContent,/Verify your work email/);assert.doesNotMatch(p.htmlContent,/Set your password/);assert.doesNotMatch(p.textContent,/mode=resetPassword/);
});
test('recipient and action URLs are validated; only HTTPS actions are accepted',()=>{
  assert.throws(()=>buildStaffInvitationEmailPayload({recipientEmail:'bad',roleName:'Auditor',verificationLink:links.verificationLink},assertStaffInvitationEmailConfigured(env)),e=>e.status===400);
  assert.throws(()=>buildStaffInvitationEmailPayload({recipientEmail:'staff@example.com',roleName:'Auditor',verificationLink:'javascript:alert(1)'},assertStaffInvitationEmailConfigured(env)),e=>e.status===502);
});
test('Brevo request is sent from the server with API key header and one employee recipient',async()=>{
  let req;const result=await sendStaffInvitationEmail({recipientEmail:'invitee@example.com',recipientName:'Invitee',roleName:'Loan Officer',...links},{env,fetchImpl:async(url,init)=>{req={url,init,payload:JSON.parse(init.body)};return{ok:true,status:201,json:async()=>({messageId:'brevo-test-id'})};}});
  assert.equal(req.url,'https://api.brevo.com/v3/smtp/email');assert.equal(req.init.headers['api-key'],env.BREVO_API_KEY);
  assert.deepEqual(req.payload.to,[{email:'invitee@example.com',name:'Invitee'}]);assert.equal(result.messageId,'brevo-test-id');
});
test('provider failures do not expose action URLs in returned errors',async()=>{
  await assert.rejects(sendStaffInvitationEmail({recipientEmail:'invitee@example.com',roleName:'Loan Officer',...links},{env,fetchImpl:async()=>({ok:false,status:401})}),e=>{
    assert.equal(e.status,502);assert.doesNotMatch(e.message,/oobCode|verify-test|reset-test/);return true;
  });
});
test('dashboard API sends generated links only to the mail helper and returns no Firebase action URLs',()=>{
  const src=readFileSync(new URL('../netlify/functions/admin-staff-access.mjs',import.meta.url),'utf8');
  assert.match(src,/sendStaffInvitationEmail/);assert.match(src,/invitationSent: true/);
  const marker=src.indexOf('return json(200, {',src.indexOf('await sendStaffInvitationEmail'));
  const end=src.indexOf('\n      });',marker);
  assert.ok(marker>=0&&end>marker);
  const response=src.slice(marker,end);
  assert.doesNotMatch(response,/verificationLink|passwordSetupLink/);
  const createStart=src.indexOf("if (action !== 'create-or-assign')");
  const createEnd=src.indexOf('target = await adminAuth.createUser',createStart);
  const newUserBranch=src.slice(createStart,createEnd);
  assert.ok(newUserBranch.length>0);assert.doesNotMatch(newUserBranch,/staff_pending|getManagedAccounts/);
  assert.match(src,/staffPasswordSetupRequired === true/);assert.match(src,/target\.customClaims\?\.role === 'staff_pending'/);
});
test('staff page shows delivery confirmation and supports separate pending invitations without action links',()=>{
  const src=readFileSync(new URL('../src/StaffAccess.jsx',import.meta.url),'utf8');
  assert.match(src,/Invitation email sent/);assert.match(src,/Pending invitations do not block/i);
  assert.doesNotMatch(src,/actionLinks|copyLink|passwordSetupLink|verificationLink/);
});
