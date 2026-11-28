import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, badRequest, methodNotAllowed } from './shared/http.mjs';
import { sendEmail } from './shared/email.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
function base(){return process.env.CASHFREE_ENV==='production'?'https://api.cashfree.com/pg':'https://sandbox.cashfree.com/pg';}
export default async (request)=>{
 if(request.method!=='POST')return methodNotAllowed('POST');
 try{
  const user=await requireUser(request,['applicant']);
  await rateLimit(user,'verify-cashfree-order',10,10*60*1000);
  const appSnap=await db.collection('agentApplications').where('uid','==',user.uid).limit(1).get();
  if(appSnap.empty)return badRequest('No application found.',404);
  const appDoc=appSnap.docs[0],app=appDoc.data(),orderId=app.currentOrderId;
  if(!orderId)return json(200,{status:app.status});
  const paymentRef=db.collection('payments').doc(orderId),paymentSnap=await paymentRef.get();
  if(!paymentSnap.exists)return badRequest('Payment record not found.',404);
  if(paymentSnap.data().status==='SUCCESS')return json(200,{status:app.status,paid:true});
  const response=await fetch(`${base()}/orders/${encodeURIComponent(orderId)}`,{headers:{'x-api-version':process.env.CASHFREE_API_VERSION||'2023-08-01','x-client-id':process.env.CASHFREE_CLIENT_ID,'x-client-secret':process.env.CASHFREE_CLIENT_SECRET}});
  const order=await response.json().catch(()=>({}));
  if(!response.ok)return json(502,{error:'Unable to verify payment with Cashfree. Try again shortly.'});
  if(order.order_status==='PAID'&&Number(order.order_amount)===Number(paymentSnap.data().amount)&&order.order_currency==='INR'){
   let newlyVerified=false;
   await db.runTransaction(async tx=>{
    const fresh=await tx.get(paymentRef);const freshApp=await tx.get(appDoc.ref);
    if(fresh.data()?.status==='SUCCESS')return;
    if(freshApp.data()?.currentOrderId!==orderId||freshApp.data()?.uid!==user.uid)throw new Error('Payment/application relationship check failed.');
    newlyVerified=true;
    tx.update(paymentRef,{status:'SUCCESS',verifiedAt:FieldValue.serverTimestamp(),providerOrderStatus:'PAID'});
    tx.update(appDoc.ref,{status:'manual_verification_pending',automaticVerification:{...freshApp.data().automaticVerification,paymentVerified:true,checkedAt:FieldValue.serverTimestamp()},paymentOrderId:orderId,updatedAt:FieldValue.serverTimestamp()});
    tx.create(db.collection('notifications').doc(),{recipientUid:user.uid,title:'Registration payment confirmed',message:'Your registration payment is confirmed. Your application is awaiting admin review.',applicationId:appDoc.id,createdAt:FieldValue.serverTimestamp(),read:false});
    tx.create(db.collection('notifications').doc(),{recipientRole:'admin',title:'Paid CSC application ready for review',message:`Application ${appDoc.id} has paid INR ${paymentSnap.data().amount} and is awaiting manual verification.`,applicationId:appDoc.id,recipientUid:null,createdAt:FieldValue.serverTimestamp(),read:false});
   });
   if(newlyVerified){
    await sendEmail({to:user.email,name:app.fullName,subject:'Bharat Financial Services — registration payment received',text:`Hello ${app.fullName},\n\nYour registration payment has been confirmed. Your CSC Agent application is awaiting manual verification.\n\nApplication ID: ${appDoc.id}\n\nBharat Financial Services`});
    if(process.env.ADMIN_NOTIFICATION_EMAIL)await sendEmail({to:process.env.ADMIN_NOTIFICATION_EMAIL,name:'Bharat Financial Services Admin',subject:'Paid CSC application awaiting review',text:`A CSC agent application has completed its Cashfree payment.\nApplication: ${appDoc.id}\nApplicant: ${app.fullName}\nAmount: INR ${paymentSnap.data().amount}\nPlease sign in to the admin dashboard to review it.`});
   }
   return json(200,{status:'manual_verification_pending',paid:true});
  }
  return json(200,{status:app.status,paid:false,providerStatus:order.order_status||'PENDING'});
 }catch(error){console.error('verify-cashfree-order',error);return json(errorStatus(error),{error:error.message||'Could not verify payment.'});}
};
