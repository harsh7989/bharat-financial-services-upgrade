const ALLOWED_KEYS = Object.freeze({
  root: ['applicant','contact','address','employment','loan','bank','kyc','references','nominee','manager','documentsProvided','call','postSanction'],
  applicant: ['name','fatherOrSpouseName','motherName','dateOfBirth','gender','dependents','maritalStatus','residenceType'],
  contact: ['primaryMobile','alternateMobile','email','landlineHome','landlineOffice','whatsapp'],
  address: ['line1','landmark','pinCode','city','district','state','yearsCurrentAddress','yearsCurrentCity','isPermanent'],
  employment: ['type','organisation','organisationType','officeAddress','officeLandmark','officePinCode','officeCity','officeDistrict','officeState','officialPhone','officialEmail','designation','natureOfWork','industryType','totalExperienceYears','currentTenureYears','netMonthlyIncome','lastYearItrAmount'],
  loan: ['product','schemeName','requestedAmount','offeredAmount','offeredTenureMonths','requestedTenureMonths','purpose','estimatedEmi','repaymentMode','productDetails'],
  productDetails: ['propertyPurpose','propertyType','propertyAddress','propertyValue','ownContribution','sellerOrBuilder','existingPropertyLoan','vehicleMake','vehicleModel','vehicleVariant','vehicleYear','vehicleRegistrationLast4','dealerName','onRoadPrice','downPayment','usedVehicleValuation','sellerName'],
  bank: ['bankName','branchName','ifsc','accountHolderName','accountLast4'],
  kyc: ['panLast4','identityProofType','identityNumberLast4'],
  reference: ['name','contactLast4','relationship'],
  nominee: ['name','relationship','gender','contactLast4'],
  manager: ['name','code'],
  call: ['outcome','language','customerConsent','customerConfirmed','callbackAt','remarks'],
  postSanction: ['approvedAmount','approvedTenureMonths','processingFees','otherCharges','insuranceAmount','disbursedAmount','disbursementDate','lenderLoanAccountLast4','reportedBy'],
});

export const LOAN_FORM_SCHEMA_VERSION = 1;
export const LOAN_PRODUCTS = Object.freeze([
  'Home Loan','Personal Loan','Loan Against Property','New Car Loan','Used Car Loan',
]);
export const EMPLOYMENT_TYPES = Object.freeze([
  'salaried_private','salaried_government','self_employed',
]);
export const TELEPHONE_CALL_OUTCOMES = Object.freeze([
  'connected','no_answer','callback_requested','wrong_number','customer_unavailable','declined',
]);
export const DOCUMENT_TYPES = Object.freeze([
  'PAN','Aadhaar (masked)','Passport','Voter ID','Driving Licence','Address Proof',
  'Salary Slip','Bank Statement','ITR','Property Documents','Business Documents','Other',
]);

function todayInIndia() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const part = type => parts.find(item => item.type === type)?.value || '';
  return part('year') + '-' + part('month') + '-' + part('day');
}

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};

function object(value, name) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) fail(name + ' must be an object.');
  return value;
}

function assertKeys(value, allowed, name) {
  const unknown = Object.keys(value).filter(key => !allowed.includes(key));
  if (unknown.length) fail('Unsupported ' + name + ' field: ' + unknown[0]);
}

function text(value, max, name) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' && typeof value !== 'number') fail(name + ' must be text.');
  const result = String(value).replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (result.length > max) fail(name + ' is too long.');
  return result;
}

function number(value, max, name, integer = false, min = 0) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed))) {
    fail(name + ' is outside the allowed range.');
  }
  return parsed;
}

function choice(value, allowed, name) {
  const result = text(value, 80, name);
  if (result && !allowed.includes(result)) fail('Invalid ' + name + '.');
  return result;
}

function mobile(value, name) {
  const result = text(value, 10, name);
  if (result && !/^[6-9]\d{9}$/.test(result)) fail(name + ' must be a valid 10-digit Indian mobile number.');
  return result;
}

function date(value, name) {
  const result = text(value, 10, name);
  if (!result) return '';
  const match = result.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const valid = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
    .toISOString().slice(0, 10) === result;
  if (!valid) fail(name + ' must be a valid date in YYYY-MM-DD calendar format.');
  return result;
}

function lastFour(value, name) {
  const result = text(value, 4, name).toUpperCase();
  if (result && !/^[A-Z0-9]{4}$/.test(result)) fail(name + ' must contain only the last four letters or digits.');
  return result;
}

function digitsLastFour(value, name) {
  const result = text(value, 4, name);
  if (result && !/^\d{4}$/.test(result)) fail(name + ' must contain exactly four digits.');
  return result;
}

function email(value, name) {
  const result = text(value, 160, name).toLowerCase();
  if (result && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) fail(name + ' is not a valid email address.');
  return result;
}

function bool(value, name, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') fail(name + ' must be true or false.');
  return value;
}

export function normalizeLoanTeleverificationForm(input, {
  leadLoan = '',
  allowOutcome = false,
} = {}) {
  const root = object(input, 'Form');
  assertKeys(root, ALLOWED_KEYS.root, 'form');
  const applicant = object(root.applicant, 'Applicant');
  const contact = object(root.contact, 'Contact');
  const address = object(root.address, 'Address');
  const employment = object(root.employment, 'Employment');
  const loan = object(root.loan, 'Loan');
  const productDetails = object(loan.productDetails, 'Loan product details');
  const bank = object(root.bank, 'Bank details');
  const kyc = object(root.kyc, 'KYC details');
  const nominee = object(root.nominee, 'Nominee');
  const manager = object(root.manager, 'Manager');
  const call = object(root.call, 'Call outcome');
  const postSanction = object(root.postSanction, 'Post-sanction details');

  assertKeys(applicant, ALLOWED_KEYS.applicant, 'applicant');
  assertKeys(contact, ALLOWED_KEYS.contact, 'contact');
  assertKeys(address, ALLOWED_KEYS.address, 'address');
  assertKeys(employment, ALLOWED_KEYS.employment, 'employment');
  assertKeys(loan, ALLOWED_KEYS.loan, 'loan');
  assertKeys(productDetails, ALLOWED_KEYS.productDetails, 'loan product details');
  assertKeys(bank, ALLOWED_KEYS.bank, 'bank details');
  assertKeys(kyc, ALLOWED_KEYS.kyc, 'KYC details');
  assertKeys(nominee, ALLOWED_KEYS.nominee, 'nominee');
  assertKeys(manager, ALLOWED_KEYS.manager, 'manager');
  assertKeys(call, ALLOWED_KEYS.call, 'call outcome');
  assertKeys(postSanction, ALLOWED_KEYS.postSanction, 'post-sanction details');

  if (!allowOutcome && Object.values(postSanction).some(value => value !== '' && value !== null && value !== undefined)) {
    fail('Post-sanction and disbursement fields require separate permission.', 403);
  }
  if (root.documentsProvided !== undefined &&
      (!Array.isArray(root.documentsProvided) || root.documentsProvided.length > DOCUMENT_TYPES.length)) {
    fail('Invalid document checklist.');
  }
  if (root.references !== undefined &&
      (!Array.isArray(root.references) || root.references.length > 2)) {
    fail('At most two references may be recorded.');
  }

  const productAliases = new Map([
    ['lap', 'Loan Against Property'],
    ['loan against property (lap)', 'Loan Against Property'],
    ['new vehicle loan', 'New Car Loan'],
    ['used vehicle loan', 'Used Car Loan'],
  ]);
  const canonicalProduct = value => {
    const raw = text(value, 80, 'loan product').replace(/\s+/g, ' ').trim().toLowerCase();
    return LOAN_PRODUCTS.find(item => item.toLowerCase() === raw) || productAliases.get(raw) || '';
  };
  const rawProduct = loan.product || leadLoan;
  const product = canonicalProduct(rawProduct);
  if (rawProduct && !product) fail('Invalid loan product.');
  const leadProduct = canonicalProduct(leadLoan);
  if (leadLoan && product && leadProduct !== product) {
    fail('The form loan product must match the lead loan product.', 409);
  }
  const employmentType = choice(employment.type, EMPLOYMENT_TYPES, 'employment type');
  const callOutcome = choice(call.outcome, TELEPHONE_CALL_OUTCOMES, 'call outcome');
  const documentsProvided = [...new Set((root.documentsProvided || []).map(value =>
    choice(value, DOCUMENT_TYPES, 'document type')
  ).filter(Boolean))];

  const references = (root.references || []).map((item, index) => {
    const ref = object(item, 'Reference ' + (index + 1));
    assertKeys(ref, ALLOWED_KEYS.reference, 'reference');
    return {
      name: text(ref.name, 100, 'Reference name'),
      contactLast4: digitsLastFour(ref.contactLast4, 'Reference contact last four'),
      relationship: text(ref.relationship, 60, 'Reference relationship'),
    };
  });

  const genderValues = ['male','female','third_gender','prefer_not_to_say'];
  const maritalValues = ['married','single','divorced','widowed','other'];
  const residenceValues = ['self_owned','rented','family_owned','hostel','company_provided','paying_guest','other'];
  const repaymentValues = ['NACH','ECS','UPI','Standing Instruction','Other'];
  const organisationValues = ['government','private','limited','public','proprietorship','partnership','society','other'];

  const ifsc = text(bank.ifsc, 11, 'IFSC').toUpperCase();
  if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) fail('Enter a valid 11-character IFSC code.');
  const pinCode = text(address.pinCode, 6, 'PIN code');
  if (pinCode && !/^\d{6}$/.test(pinCode)) fail('PIN code must contain six digits.');
  const employmentPinCode = text(employment.officePinCode, 6, 'Office PIN code');
  if (employmentPinCode && !/^\d{6}$/.test(employmentPinCode)) fail('Office PIN code must contain six digits.');

  const approvedAmount = number(postSanction.approvedAmount, 100000000, 'Approved amount');
  const disbursedAmount = number(postSanction.disbursedAmount, 100000000, 'Disbursed amount');
  const disbursementDate = date(postSanction.disbursementDate, 'Disbursement date');
  if (disbursedAmount !== null && approvedAmount === null) {
    fail('Enter the lender-approved amount before recording the disbursed amount.');
  }
  if (disbursedAmount !== null && approvedAmount !== null && disbursedAmount > approvedAmount) {
    fail('Disbursed amount cannot exceed the approved amount.');
  }
  if (disbursedAmount > 0 && !disbursementDate) fail('A disbursement date is required when an amount has been disbursed.');
  if (disbursementDate && disbursementDate > todayInIndia()) {
    fail('Disbursement date cannot be in the future.');
  }

  const productDetailsResult = {
    propertyPurpose: text(productDetails.propertyPurpose, 120, 'Property purpose'),
    propertyType: text(productDetails.propertyType, 120, 'Property type'),
    propertyAddress: text(productDetails.propertyAddress, 300, 'Property address'),
    propertyValue: number(productDetails.propertyValue, 100000000, 'Property value'),
    ownContribution: number(productDetails.ownContribution, 100000000, 'Own contribution'),
    sellerOrBuilder: text(productDetails.sellerOrBuilder, 160, 'Seller or builder'),
    existingPropertyLoan: text(productDetails.existingPropertyLoan, 250, 'Existing property loan'),
    vehicleMake: text(productDetails.vehicleMake, 100, 'Vehicle make'),
    vehicleModel: text(productDetails.vehicleModel, 100, 'Vehicle model'),
    vehicleVariant: text(productDetails.vehicleVariant, 100, 'Vehicle variant'),
    vehicleYear: number(productDetails.vehicleYear, new Date().getFullYear() + 1, 'Vehicle year', true, 1900),
    vehicleRegistrationLast4: lastFour(productDetails.vehicleRegistrationLast4, 'Vehicle registration last four'),
    dealerName: text(productDetails.dealerName, 160, 'Dealer name'),
    onRoadPrice: number(productDetails.onRoadPrice, 100000000, 'On-road price'),
    downPayment: number(productDetails.downPayment, 100000000, 'Down payment'),
    usedVehicleValuation: number(productDetails.usedVehicleValuation, 100000000, 'Used vehicle valuation'),
    sellerName: text(productDetails.sellerName, 160, 'Seller name'),
  };

  return {
    applicant: {
      name: text(applicant.name, 100, 'Applicant name'),
      fatherOrSpouseName: text(applicant.fatherOrSpouseName, 100, 'Father/spouse name'),
      motherName: text(applicant.motherName, 100, 'Mother name'),
      dateOfBirth: (() => {
        const value = date(applicant.dateOfBirth, 'Date of birth');
        if (value && value < '1900-01-01') fail('Enter a valid date of birth.');
        if (value && value > new Date().toISOString().slice(0, 10)) fail('Date of birth cannot be in the future.');
        return value;
      })(),
      gender: choice(applicant.gender, genderValues, 'gender'),
      dependents: number(applicant.dependents, 30, 'Dependants', true),
      maritalStatus: choice(applicant.maritalStatus, maritalValues, 'marital status'),
      residenceType: choice(applicant.residenceType, residenceValues, 'residence type'),
    },
    contact: {
      primaryMobile: mobile(contact.primaryMobile, 'Primary mobile'),
      alternateMobile: mobile(contact.alternateMobile, 'Alternate mobile'),
      email: email(contact.email, 'Email'),
      landlineHome: text(contact.landlineHome, 20, 'Home landline'),
      landlineOffice: text(contact.landlineOffice, 20, 'Office landline'),
      whatsapp: mobile(contact.whatsapp, 'WhatsApp number'),
    },
    address: {
      line1: text(address.line1, 300, 'Address'),
      landmark: text(address.landmark, 120, 'Landmark'),
      pinCode,
      city: text(address.city, 80, 'City'),
      district: text(address.district, 80, 'District'),
      state: text(address.state, 80, 'State'),
      yearsCurrentAddress: number(address.yearsCurrentAddress, 80, 'Years at current address'),
      yearsCurrentCity: number(address.yearsCurrentCity, 80, 'Years in current city'),
      isPermanent: bool(address.isPermanent, 'Permanent address'),
    },
    employment: {
      type: employmentType,
      organisation: text(employment.organisation, 160, 'Organisation/business'),
      organisationType: choice(employment.organisationType, organisationValues, 'organisation type'),
      officeAddress: text(employment.officeAddress, 300, 'Office/business address'),
      officeLandmark: text(employment.officeLandmark, 120, 'Office landmark'),
      officePinCode: employmentPinCode,
      officeCity: text(employment.officeCity, 80, 'Office city'),
      officeDistrict: text(employment.officeDistrict, 80, 'Office district'),
      officeState: text(employment.officeState, 80, 'Office state'),
      officialPhone: text(employment.officialPhone, 20, 'Official phone'),
      officialEmail: email(employment.officialEmail, 'Official email'),
      designation: employmentType === 'self_employed' ? '' : text(employment.designation, 100, 'Designation'),
      natureOfWork: text(employment.natureOfWork, 160, 'Nature of work/business'),
      industryType: employmentType === 'self_employed' ? text(employment.industryType, 120, 'Industry type') : '',
      totalExperienceYears: number(employment.totalExperienceYears, 80, 'Total work/business experience'),
      currentTenureYears: number(employment.currentTenureYears, 80, 'Current job/business tenure'),
      netMonthlyIncome: number(employment.netMonthlyIncome, 100000000, 'Net monthly income'),
      lastYearItrAmount: number(employment.lastYearItrAmount, 100000000, 'Last year ITR amount'),
    },
    loan: {
      product,
      schemeName: text(loan.schemeName, 120, 'Scheme name'),
      requestedAmount: number(loan.requestedAmount, 100000000, 'Requested amount'),
      offeredAmount: number(loan.offeredAmount, 100000000, 'Indicative offered amount'),
      offeredTenureMonths: number(loan.offeredTenureMonths, 600, 'Indicative offered tenure', true, 1),
      requestedTenureMonths: number(loan.requestedTenureMonths, 600, 'Requested tenure', true, 1),
      purpose: text(loan.purpose, 250, 'Loan purpose'),
      estimatedEmi: number(loan.estimatedEmi, 100000000, 'Estimated EMI'),
      repaymentMode: choice(loan.repaymentMode, repaymentValues, 'repayment mode'),
      productDetails: productDetailsResult,
    },
    bank: {
      bankName: text(bank.bankName, 120, 'Bank name'),
      branchName: text(bank.branchName, 120, 'Bank branch'),
      ifsc,
      accountHolderName: text(bank.accountHolderName, 120, 'Account holder name'),
      accountLast4: digitsLastFour(bank.accountLast4, 'Bank account last four'),
    },
    kyc: {
      panLast4: lastFour(kyc.panLast4, 'PAN last four'),
      identityProofType: text(kyc.identityProofType, 80, 'Identity proof type'),
      identityNumberLast4: lastFour(kyc.identityNumberLast4, 'Identity proof last four'),
    },
    references,
    nominee: {
      name: text(nominee.name, 100, 'Nominee name'),
      relationship: text(nominee.relationship, 60, 'Nominee relationship'),
      gender: choice(root.nominee?.gender, genderValues, 'nominee gender'),
      contactLast4: digitsLastFour(nominee.contactLast4, 'Nominee contact last four'),
    },
    manager: {
      name: text(manager.name, 100, 'Manager name'),
      code: text(manager.code, 40, 'Manager code'),
    },
    documentsProvided,
    call: {
      outcome: callOutcome,
      language: text(call.language, 60, 'Call language'),
      customerConsent: bool(call.customerConsent, 'Customer consent to continue', null),
      customerConfirmed: bool(call.customerConfirmed, 'Customer confirmation', null),
      callbackAt: date(call.callbackAt, 'Callback date'),
      remarks: text(call.remarks, 1500, 'Call remarks'),
    },
    postSanction: allowOutcome ? {
      approvedAmount,
      approvedTenureMonths: number(postSanction.approvedTenureMonths, 600, 'Approved tenure', true, 1),
      processingFees: number(postSanction.processingFees, 10000000, 'Processing fees'),
      otherCharges: number(postSanction.otherCharges, 10000000, 'Other charges'),
      insuranceAmount: number(postSanction.insuranceAmount, 10000000, 'Insurance amount'),
      disbursedAmount,
      disbursementDate,
      lenderLoanAccountLast4: digitsLastFour(postSanction.lenderLoanAccountLast4, 'Loan account last four'),
      reportedBy: text(postSanction.reportedBy, 120, 'Outcome reported by'),
    } : {},
  };
}


export function assertLoanTeleverificationComplete(form) {
  const fail = message => {
    throw Object.assign(new Error(message), { status: 422, code: 'FORM_INCOMPLETE' });
  };
  if (!form?.applicant?.name || !form?.applicant?.dateOfBirth || !form?.applicant?.gender) {
    fail('Complete the applicant name, date of birth and gender before marking the form complete.');
  }
  if (!form?.contact?.primaryMobile) {
    fail('A verified primary mobile number is required before completing the form.');
  }
  if (!form?.address?.line1 || !form?.address?.pinCode || !form?.address?.city || !form?.address?.state) {
    fail('Complete the customer residential address, PIN code, city and state before completing the form.');
  }
  if (!form?.employment?.type || !form?.employment?.organisation) {
    fail('Complete the customer occupation type and organisation/business details.');
  }
  const hasIncome = Number(form.employment.netMonthlyIncome) > 0 || Number(form.employment.lastYearItrAmount) > 0;
  if (!hasIncome) fail('Enter net monthly income or the last financial year ITR amount.');
  if (form.employment.type === 'self_employed') {
    if (!form.employment.natureOfWork || !form.employment.industryType) {
      fail('Complete the nature of business and industry type for a self-employed applicant.');
    }
  } else if (!form.employment.designation || !form.employment.natureOfWork) {
    fail('Complete the designation and nature of work for a salaried applicant.');
  }
  if (!form?.loan?.product || !(Number(form.loan.requestedAmount) > 0) || !form.loan.purpose) {
    fail('Complete the loan product, customer-requested amount and purpose.');
  }
  const product = form.loan.product;
  const details = form.loan.productDetails || {};
  if (product === 'Home Loan') {
    if (!details.propertyPurpose || !details.propertyType || !details.propertyAddress) {
      fail('Complete the home-loan property purpose, type and location.');
    }
  } else if (product === 'Loan Against Property') {
    if (!details.propertyType || !details.propertyAddress || !(Number(details.propertyValue) > 0)) {
      fail('Complete the property type, location and estimated value for the loan against property.');
    }
  } else if (product === 'New Car Loan') {
    if (!details.vehicleMake || !details.vehicleModel || !details.vehicleVariant ||
        !details.dealerName || !(Number(details.onRoadPrice) > 0)) {
      fail('Complete the make, model, variant, dealer and on-road price for a new-car loan.');
    }
  } else if (product === 'Used Car Loan') {
    if (!details.vehicleMake || !details.vehicleModel || !details.vehicleYear ||
        !details.sellerName || !(Number(details.usedVehicleValuation) > 0)) {
      fail('Complete the make, model, year, seller and valuation for a used-car loan.');
    }
  }
  if (form.call?.outcome !== 'connected' || form.call?.customerConsent !== true || form.call?.customerConfirmed !== true) {
    fail('A completed tele-verification requires a connected call, customer consent to continue and customer confirmation of the details. Save this attempt as a draft otherwise.');
  }
  return true;
}
