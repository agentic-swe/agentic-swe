'use strict';

/**
 * Turn arbitrary text into a URL-safe slug.
 * @param {string} text
 * @param {{ separator?: string, maxLength?: number }} [options]
 * @returns {string}
 */
function slugify(text, options = {}) {
  if (typeof text !== 'string') throw new TypeError('slugify expects a string');
  const separator = options.separator ?? '-';
  if (!/^[-_.~]?$/.test(separator)) throw new RangeError('separator must be one of "-", "_", ".", "~" or empty');
  const words = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let slug = words.join(separator);
  if (Number.isInteger(options.maxLength) && options.maxLength >= 0 && slug.length > options.maxLength) {
    slug = slug.slice(0, options.maxLength);
    if (separator) {
      while (slug.endsWith(separator)) slug = slug.slice(0, -separator.length);
    }
  }
  return slug;
}

/**
 * Shorten text to at most `max` characters, ending with an ellipsis when cut.
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
function truncate(text, max) {
  if (typeof text !== 'string') throw new TypeError('truncate expects a string');
  if (!Number.isInteger(max) || max < 1) throw new RangeError('max must be a positive integer');
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

module.exports = { slugify, truncate };
