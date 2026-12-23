import { cleanText } from '../changes/contract.js';

export function safeFolderPath(path, token) {
  return typeof path === 'string' && path.length <= 512 && path.isWellFormed() && !/\p{Cc}/u.test(path)
    && cleanText(path, token) === path && path.replaceAll('\\/', '_').split('/').every(part => part.trim());
}
