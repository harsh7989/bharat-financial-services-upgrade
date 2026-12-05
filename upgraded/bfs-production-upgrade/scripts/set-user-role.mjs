import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const [uid, role, name = '', agentType = 'csc'] = process.argv.slice(2);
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
const claims={...(existing.customClaims||{}),role};
if(role==='agent'){claims.agentType=agentType==='sales'?'sales':'csc';}
else {delete claims.agentType;delete claims.agentId;}
await auth.setCustomUserClaims(uid,claims);
const displayName=name||existing.displayName||existing.email||'User';
const email=existing.email||'';
await db.collection('users').doc(uid).set({email,displayName,role,...(role==='agent'?{agentType:claims.agentType,status:'active',...(claims.agentId?{agentId:claims.agentId}:{})}:{}),updatedAt:FieldValue.serverTimestamp()},{merge:true});
if(role==='agent'){
  await db.collection('agentProfiles').doc(uid).set({
    uid,displayName,email,agentType:claims.agentType,
    ...(claims.agentId?{agentId:claims.agentId}:{}),
    status:'active',updatedAt:FieldValue.serverTimestamp(),
  },{merge:true});
}
console.log(`Set ${uid} role to ${role}. The user must sign out and sign back in (or force-refresh the ID token).`);
