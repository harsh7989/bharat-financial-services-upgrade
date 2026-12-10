import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const raw=process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
if(!raw) throw new Error('Set FIREBASE_SERVICE_ACCOUNT_JSON in your local shell.');
const key=JSON.parse(raw); key.private_key=key.private_key.replace(/\\n/g,'\n');
const app=getApps()[0]||initializeApp({credential:cert(key)});
const db=getFirestore(app);
const questions=[
 {id:'call_answered',label:'Did the customer answer the call?',options:['Yes','No','Call Busy','Switched Off','Invalid Number'],order:1},
 {id:'applied_for_loan',label:'Has the customer confirmed that they applied for the loan?',options:['Yes','No','Not Sure'],order:2},
 {id:'loan_requirement',label:'Has the customer confirmed their loan requirement?',options:['Yes','No','Requires Further Discussion'],order:3},
 {id:'address_correct',label:'Is the customer residential address correct?',options:['Yes','No','Address Needs Verification'],order:4},
 {id:'employment_correct',label:'Is the customer employment/business information correct?',options:['Yes','No','Partially Correct','Not Confirmed'],order:5},
 {id:'interest',label:'Is the customer interested in proceeding?',options:['Yes','No','Needs More Time','Call Back Required'],order:6},
 {id:'documents',label:'Has the customer confirmed the required documents?',options:['Yes','No','Some Documents Pending'],order:7},
 {id:'overall_result',label:'Overall telephone verification result',options:['Verified','Partially Verified','Rejected','Pending','Call Back Required'],order:8},
];
for(const q of questions){const {id,...data}=q;await db.collection('verificationQuestions').doc(id).set({...data,active:true,updatedAt:FieldValue.serverTimestamp()},{merge:true});}
console.log(`Seeded ${questions.length} telephone verification questions. Existing question history was preserved.`);
