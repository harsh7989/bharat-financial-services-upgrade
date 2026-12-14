const APPLICANT_UPLOAD_STATUSES = new Set([
  'payment_pending',
  'manual_verification_pending',
  'additional_information_requested',
]);

export function isApplicantUploadStatusAllowed(status) {
  return APPLICANT_UPLOAD_STATUSES.has(String(status || ''));
}

export function assertApplicantUploadStatusAllowed(status) {
  if (!isApplicantUploadStatusAllowed(status)) {
    throw Object.assign(
      new Error('Documents cannot be uploaded in the current application state.'),
      { status: 409, code: 'APPLICATION_UPLOAD_CLOSED' },
    );
  }
  return true;
}

export function assertFileDeletionAllowed(user, kind) {
  if (!['document', 'visit-image', 'generated'].includes(kind)) {
    throw Object.assign(new Error('Invalid file category.'), { status: 400 });
  }
  if (['visit-image', 'generated'].includes(kind) && user?.role !== 'admin') {
    throw Object.assign(
      new Error('Only the System Owner can delete administrator-managed files.'),
      { status: 403 },
    );
  }
  return true;
}

export function buildStagingObjectKey(fileId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(fileId || ''))) {
    throw Object.assign(new Error('Invalid upload ID.'), { status: 400 });
  }
  return `staging/uploads/${fileId}`;
}

export function buildPermanentObjectKey({ targetType, targetId, kind, fileId, attemptId, extension }) {
  if (!['application', 'lead'].includes(targetType) ||
      !/^[0-9a-f-]{36}$/i.test(String(fileId || '')) ||
      !/^[0-9a-f-]{36}$/i.test(String(attemptId || '')) ||
      !/^[a-z0-9]{1,10}$/i.test(String(extension || ''))) {
    throw Object.assign(new Error('Invalid permanent upload key parameters.'), { status: 400 });
  }
  let prefix;
  if (targetType === 'application') {
    if (kind !== 'documents') throw Object.assign(new Error('Invalid application file category.'), { status: 400 });
    prefix = `private/applications/${targetId}/documents`;
  } else {
    if (!['documents', 'visit-images'].includes(kind)) throw Object.assign(new Error('Invalid lead file category.'), { status: 400 });
    prefix = `private/leads/${targetId}/${kind}`;
  }
  return `${prefix}/${fileId}-${attemptId}.${extension.toLowerCase()}`;
}
