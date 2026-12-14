export function recordLegacyLeadWriteFailure(counts) {
  counts.failedWrites++;
}

export function legacyLeadImportExitCode(counts) {
  return counts.failedWrites > 0 ? 1 : 0;
}
