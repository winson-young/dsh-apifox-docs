export const localKinds = ['localAdded', 'localModified', 'localRemoved', 'reviewRequired'];
export const localIssues = ['paramsUnknown', 'responseUnknown', 'parseUnknown'];

export function validLocalFilters({ query = '', method = '', kind = '', issue = '' }) {
  return typeof query === 'string' && query.length <= 400 && [...query].length <= 200
    && typeof method === 'string' && /^[A-Z]{0,16}$/.test(method)
    && (kind === '' || localKinds.includes(kind)) && (issue === '' || localIssues.includes(issue));
}
