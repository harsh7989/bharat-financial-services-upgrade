export function summarizeCodeQLSarif(document) {
  const findings = [];
  for (const run of document?.runs || []) {
    const driverRules = run?.tool?.driver?.rules || [];
    const rules = new Map(driverRules.map(rule => [rule.id, rule]));
    for (const result of run?.results || []) {
      const ruleId = result.ruleId || driverRules[result.ruleIndex]?.id || 'unknown-rule';
      const rule = rules.get(ruleId) || driverRules[result.ruleIndex] || {};
      const tags = rule.properties?.tags || [];
      const isSecurityRule = Array.isArray(tags) && tags.some(tag =>
        typeof tag === 'string' && (tag === 'security' || tag.startsWith('security/'))
      );
      const severityRaw = result.properties?.['security-severity'] ??
        rule.properties?.['security-severity'] ?? '';
      const severity = Number.parseFloat(String(severityRaw));
      const level = String(result.level || 'warning').toLowerCase();
      const location = result.locations?.[0]?.physicalLocation;
      const finding = {
        ruleId,
        level,
        security: isSecurityRule,
        severity: Number.isFinite(severity) ? severity : null,
        message: String(result.message?.text || result.message?.markdown || '').replace(/\s+/g, ' ').slice(0, 500),
        uri: location?.artifactLocation?.uri || '',
        line: location?.region?.startLine || null,
      };
      findings.push(finding);
    }
  }
  const highOrCritical = findings.filter(finding =>
    finding.security && (
      (finding.severity !== null && finding.severity >= 7) ||
      (finding.severity === null && finding.level === 'error')
    )
  );
  return { findings, highOrCritical };
}
