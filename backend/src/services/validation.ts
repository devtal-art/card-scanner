import { z } from 'zod';
import type { ContactFields } from '../db/models.js';
import { invalid } from '../lib/errors.js';

const line = (max = 200) => z.string().max(max, `Use ${max} characters or fewer`).default('').transform((v) => v.replace(/\s+/g, ' ').trim());
const block = (max: number) => z.string().max(max, `Use ${max} characters or fewer`).default('').transform((v) => v.trim());
const link = line(300).refine((v) => !/^(javascript|data|vbscript):/i.test(v), 'Enter a web address');
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:".]{2,}$/;

/** Drafts may hold half-corrected values, so formats are only enforced on approval and on contact edits. */
export const contactDraft = z.object({
  fullName: line(), company: line(), designation: line(), department: line(), website: link,
  address: block(1000), city: line(), state: line(), country: line(), linkedin: link, category: line(60), additionalInfo: block(5000),
  phones: z.array(z.object({ number: line(60), label: line(30) })).max(15).default([]).transform((v) => v.filter((p) => p.number)),
  emails: z.array(line(254)).max(15).default([]).transform((v) => [...new Set(v.filter(Boolean).map((e) => e.toLowerCase()))]),
  otherLinks: z.array(link).max(15).default([]).transform((v) => v.filter(Boolean)),
});

/** Checks a complete contact, reporting problems against each form field. */
export function checkContact(fields: ContactFields): ContactFields {
  const problems: Record<string, string> = {};
  if (!fields.fullName && !fields.company) problems.fullName = 'Enter a name or a company';
  fields.emails.forEach((email, i) => {
    if (!EMAIL.test(email)) problems[`emails.${i}`] = 'This is not a complete email address';
  });
  fields.phones.forEach((phone, i) => {
    const digits = phone.number.replace(/\D/g, '').length;
    const letters = /[a-z@]/i.test(phone.number.replace(/\b(ext|x)\b\.?/gi, ''));
    if (digits < 5 || digits > 20 || letters) problems[`phones.${i}`] = 'This is not a complete phone number';
  });
  if (Object.keys(problems).length) throw invalid('Some details need correcting before this can be saved.', problems);
  return fields;
}

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw invalid('Some of the information sent was not valid.', Object.fromEntries(result.error.issues.map((i) => [i.path.join('.'), i.message])));
}
