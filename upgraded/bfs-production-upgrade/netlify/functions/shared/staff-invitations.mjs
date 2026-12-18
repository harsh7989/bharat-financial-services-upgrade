const BREVO_SEND_URL='https://api.brevo.com/v3/smtp/email';
const EMAIL_PATTERN=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function invitationError(message,status=503){return Object.assign(new Error(message),{status});}
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function safeActionUrl(value,label){
  if(typeof value!=='string'||!value.trim())return null;
  let parsed;try{parsed=new URL(value);}catch{throw invitationError(`The generated ${label} link is invalid.`,502);}
  if(parsed.protocol!=='https:')throw invitationError(`The generated ${label} link is not secure.`,502);
  return parsed.toString();
}
export function assertStaffInvitationEmailConfigured(env=process.env){
  const apiKey=String(env.BREVO_API_KEY||'').trim(),senderEmail=String(env.MAIL_FROM||'').trim();
  if(!apiKey||!senderEmail)throw invitationError('Staff invitation email is not configured. Add BREVO_API_KEY and MAIL_FROM to the Netlify environment variables, then redeploy the preview.',503);
  if(!EMAIL_PATTERN.test(senderEmail))throw invitationError('MAIL_FROM must be a verified sender email address.',503);
  return {apiKey,senderEmail,senderName:String(env.MAIL_FROM_NAME||'Bharat Financial Services').trim().slice(0,70)};
}
export function buildStaffInvitationEmailPayload({recipientEmail,recipientName,roleName,verificationLink,passwordSetupLink},config){
  const to=String(recipientEmail||'').trim().toLowerCase();
  if(!EMAIL_PATTERN.test(to))throw invitationError('A valid staff recipient email is required.',400);
  const verifyUrl=safeActionUrl(verificationLink,'email verification'),setupUrl=safeActionUrl(passwordSetupLink,'password setup');
  if(!verifyUrl&&!setupUrl)throw invitationError('No valid staff invitation action is available.',400);
  const name=String(recipientName||to).trim().slice(0,100),role=String(roleName||'BFS Staff').trim().slice(0,100);
  const actionRows=[
    ...(setupUrl?[`<p><a href="${escapeHtml(setupUrl)}" style="display:inline-block;padding:12px 18px;background:#123a63;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">Set or reset your password</a></p>`]:[]),
    ...(verifyUrl?[`<p><a href="${escapeHtml(verifyUrl)}" style="display:inline-block;padding:12px 18px;background:#123a63;color:#fff;text-decoration:none;border-radius:6px;font-weight:600">Verify your work email</a></p>`]:[]),
  ];
  const subject=`Invitation to Bharat Financial Services — ${role}`;
  const textContent=[
    `Hello ${name},`,'',`You have been invited to join Bharat Financial Services as ${role}.`,'',
    ...(setupUrl?[`Set or reset your password if needed: ${setupUrl}`]:['Your existing password remains unchanged.']),
    ...(verifyUrl?[`Verify your work email: ${verifyUrl}`]:[]),'',
    'Your staff access remains inactive until an administrator activates your role after the required setup and email verification.',
    'If you were not expecting this invitation, contact the BFS administrator.','','Bharat Financial Services',
  ].join('\n');
  const htmlContent=`<!doctype html><html><body style="font-family:Arial,sans-serif;color:#172b3d;line-height:1.55"><div style="max-width:600px;margin:24px auto;padding:28px;border:1px solid #e1e7ed;border-radius:12px"><h2 style="color:#123a63">You're invited to Bharat Financial Services</h2><p>Hello ${escapeHtml(name)},</p><p>You have been invited to join BFS as <strong>${escapeHtml(role)}</strong>.</p><p>Work account: <strong>${escapeHtml(to)}</strong></p>${actionRows.join('')}<p style="color:#526273">Your staff access remains inactive until an administrator activates your role after the required setup and email verification.</p><p style="font-size:13px;color:#64748b">If you were not expecting this invitation, contact the BFS administrator.</p><p>Bharat Financial Services</p></div></body></html>`;
  return {sender:{email:config.senderEmail,name:config.senderName},to:[{email:to,name}],subject,htmlContent,textContent,tags:['staff-invitation']};
}
export async function sendStaffInvitationEmail(invitation,options={}){
  const config=assertStaffInvitationEmailConfigured(options.env||process.env),fetchImpl=options.fetchImpl||globalThis.fetch;
  if(typeof fetchImpl!=='function')throw invitationError('Email delivery is unavailable on this server.',503);
  const payload=buildStaffInvitationEmailPayload(invitation,config);let response;
  try{response=await fetchImpl(BREVO_SEND_URL,{method:'POST',headers:{accept:'application/json','api-key':config.apiKey,'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(12000)});}
  catch{throw invitationError('The invitation email could not reach the email service. The employee account remains pending; retry the invitation after checking the email service.',502);}
  if(!response.ok)throw invitationError(`The email service rejected the invitation (HTTP ${response.status}). The employee account remains pending; use Resend invitation email after resolving the email configuration.`,502);
  let result={};try{result=await response.json();}catch{}
  return {messageId:typeof result.messageId==='string'?result.messageId:null};
}
export {BREVO_SEND_URL};
