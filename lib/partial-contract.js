const sections = ['params', 'requestBody', 'responses'];
const contentCodes = new Set(['request_unknown', 'parameter_unknown', 'body_unknown',
  'response_schema_unknown', 'response_format_unknown', 'download_type_unknown']);
const incomplete = value => value === 'partial' || value === 'unknown';

export function incompleteResponse(endpoint) {
  return incomplete(endpoint?.completeness?.responses);
}

// Even a legacy, manually reviewed operation must not replace an explicitly unknown section.
export function incompleteSections(endpoint) {
  return sections.filter(key => incomplete(endpoint?.completeness?.[key]));
}

// Only the scanner can grant section-level fallback. Never infer route identity from notes,
// legacy confidence alone, or a partial list of diagnostics.
export function partialSections(endpoint) {
  if (endpoint?.confidence !== 'uncertain' || endpoint.reviewable !== true) return [];
  return contentSections(endpoint);
}

// Old local observations lack route eligibility. They can prove prior presence, never upload rights.
export function contentSections({ diagnosticCodes, completeness }) {
  if (!Array.isArray(diagnosticCodes) || !diagnosticCodes.length || !diagnosticCodes.every(code =>
    contentCodes.has(code) || (typeof code === 'string' && code.startsWith('validation_rules_')))) return [];
  if (!sections.every(key => completeness?.[key] === 'complete' || incomplete(completeness?.[key]))) return [];
  return sections.filter(key => incomplete(completeness[key]));
}
