import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const [uid, role, name = '', agentType = 'csc'] = process.argv.slice(2);
const PRIMARY_ADMIN_EMAIL = 'harsh.sharma@bharatfinance.capital';
if (!uid || !['admin','agent','applicant'].includes(role)) {
  console.error('Usage: node scripts/set-user-role.mjs <FIREBASE_AUTH_UID> <admin|agent|applicant> [displayName] [csc|sales]');
  process.exit(1);
}
const raw=process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if(!raw) throw new Error('Set FIREBASE_SERVICE_ACCOUNT_JSON in your local shell; never commit it.');
const key=JSON.parse(raw); key.private_key=key.private_key.replace(/\\n/g,'\n');
const app=getApps()[0]||initializeApp({credential:cert(key)});
const auth=getAuth(app); const db=getFirestore(app);
const existing=await auth.getUser(uid);
const ownerMarkerRef=db.collection('settings').doc('adminBootstrap');
const ownerMarker=await ownerMarkerRef.get();
if(role==='admin'){
  if(String(existing.email||'').toLowerCase()!==PRIMARY_ADMIN_EMAIL||!existing.emailVerified){
    throw new Error('Only the verified primary owner mailbox can receive the System Owner role.');
  }
  const currentOwnerUid=ownerMarker.exists?ownerMarker.data()?.uid:null;
  if(currentOwnerUid&&currentOwnerUid!==uid){
    throw new Error('A different System Owner UID is already registered. Do not transfer ownership with this general role script.');
  }
  await ownerMarkerRef.set({uid,email:PRIMARY_ADMIN_EMAIL,createdAt:FieldValue.serverTimestamp(),source:'trusted-role-script'},{merge:true});
}else if(ownerMarker.exists&&ownerMarker.data()?.uid===uid){
  throw new Error('The protected System Owner cannot be demoted with this script.');
}
const claims={...(existing.customClaims||{}),role};
if(role==='agent'){claims.agentType=agentType==='sales'?'sales':'csc';}
else {delete claims.agentType;delete claims.agentId;delete claims.staffRoleId;for(const key of ['admin','systemOwner','system_owner','superAdmin','super_admin','isAdmin'])delete claims[key];}
await auth.setCustomUserClaims(uid,claims);
await auth.revokeRefreshTokens(uid);
if(role!=='admin'){
  await db.collection('staffAccess').doc(uid).set({active:false,roleId:null,validAfter:Math.floor(Date.now()/1000),status:'role_changed',updatedAt:FieldValue.serverTimestamp()},{merge:true});
}
await db.collection('users').doc(uid).set({email:existing.email||'',displayName:name||existing.displayName||existing.email||'User',role,...(role==='agent'?{agentType:claims.agentType}:{}),updatedAt:FieldValue.serverTimestamp()},{merge:true});
console.log(`Set ${uid} role to ${role}. The user must sign out and sign back in (or force-refresh the ID token).`);
