/**
 * Text somebody else wrote, ready to be shown: one line, without control characters, and without the marks that make a
 * name read backwards to pass for another.
 */
export const tidy = (text: string): string => text.replace(/[\p{Cc}\s\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim()
