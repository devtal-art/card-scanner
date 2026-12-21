import { useId, type ReactNode } from 'react';
import type { Extracted, FieldName, Fields, Scan } from '../types';

export const LABELS: Record<FieldName, string> = {
  fullName: 'Full name', company: 'Company', designation: 'Designation', department: 'Department', phones: 'Phone numbers', emails: 'Email addresses',
  website: 'Website', address: 'Address', city: 'City', state: 'State', country: 'Country', linkedin: 'LinkedIn', otherLinks: 'Other links',
  additionalInfo: 'Additional information', category: 'Category',
};
export const FIELD_ORDER = Object.keys(LABELS) as FieldName[];
export const EMPTY: Fields = {
  fullName: '', company: '', designation: '', department: '', phones: [], emails: [], website: '', address: '', city: '', state: '', country: '',
  linkedin: '', otherLinks: [], additionalInfo: '', category: '',
};
export const pickFields = (source: Fields): Fields => Object.fromEntries(FIELD_ORDER.map((f) => [f, source[f]])) as unknown as Fields;
export const showValue = (value: Fields[FieldName]) => (typeof value === 'string' ? value : value.map((v) => (typeof v === 'string' ? v : v.number)).join('\n'));

const PHONE_LABELS = ['', 'mobile', 'office', 'direct', 'whatsapp', 'fax', 'other'];

/** Turn OCR output into editable values. Anything that was not on the card stays empty. */
export function fromExtraction(scan: Scan): Fields {
  const found = scan.extraction?.fields;
  if (!found) return { ...EMPTY };
  const list = (name: string) => (found[name] as Extracted[] | undefined) ?? [];
  const values = { ...EMPTY };
  for (const name of FIELD_ORDER) {
    const item = found[name];
    if (item && typeof item === 'object' && !Array.isArray(item)) (values as unknown as Record<string, string>)[name] = item.value;
  }
  return {
    ...values, additionalInfo: String(found.additionalInfo ?? ''), emails: list('emails').map((e) => e.value), otherLinks: list('otherLinks').map((o) => o.value),
    phones: list('phones').map((p) => ({ number: p.value, label: p.label ?? '' })),
  };
}

const LOW_OCR = 0.85;
/** Why a value deserves a second look: poor recognition and weak classification are reported separately. */
export function doubt(item: Extracted | undefined | null): string {
  if (!item) return '';
  const reasons = [];
  if (item.ocrConfidence < LOW_OCR) reasons.push(`text was hard to read (OCR confidence ${Math.round(item.ocrConfidence * 100)}%)`);
  if (item.certainty === 'weak') reasons.push(`not sure this is the right field (${item.basis.toLowerCase()})`);
  return reasons.length ? `Check this: ${reasons.join('; ')}` : '';
}

interface Props {
  value: Fields;
  onChange: (next: Fields, field: FieldName) => void;
  errors?: Record<string, string>;
  categories: string[];
  /** Review mode: highlights missing and uncertain values until the user changes them. */
  scan?: Scan;
  touched?: Set<string>;
  conflicts?: Record<string, ReactNode>;
}

export function ContactForm({ value, onChange, errors = {}, categories, scan, touched, conflicts = {} }: Props) {
  const base = useId();
  const set = <K extends FieldName>(field: K, next: Fields[K]) => onChange({ ...value, [field]: next }, field);
  const extracted = scan?.extraction?.fields;

  /** Match by value, not position, so removing one entry does not move a warning onto another. */
  const hintFor = (field: FieldName, current: string) => {
    const item = extracted?.[field];
    if (Array.isArray(item)) return doubt(item.find((i) => i.value === current));
    return item && typeof item === 'object' && item.value === current && !touched?.has(field) ? doubt(item) : '';
  };
  const note = (id: string, error: string | undefined, hint: string, missing: boolean) => (
    error ? <p id={id} className="cc-field-error"><i className="bi bi-exclamation-circle" aria-hidden /> {error}</p>
      : hint ? <p id={id} className="cc-field-check"><i className="bi bi-exclamation-triangle" aria-hidden /> {hint}</p>
        : missing ? <p id={id} className="cc-field-missing">Not found on the card</p> : null
  );
  const tone = (error: string | undefined, hint: string, missing: boolean) => (error ? 'cc-has-error' : hint ? 'cc-has-check' : missing ? 'cc-is-missing' : '');

  const text = (field: Exclude<FieldName, 'phones' | 'emails' | 'otherLinks'>, options: { type?: string; rows?: number; wide?: boolean; mode?: 'url' } = {}) => {
    const id = `${base}-${field}`;
    const hint = hintFor(field, value[field]);
    const missing = Boolean(scan) && !value[field] && field !== 'additionalInfo';
    const shared = {
      id, value: value[field], className: `lh-input ${tone(errors[field], hint, missing)}`, 'aria-invalid': Boolean(errors[field]), 'aria-describedby': `${id}-note`,
      onChange: (e: { target: { value: string } }) => set(field, e.target.value), autoComplete: 'off',
    };
    return (
      <div className={options.wide ? 'cc-field cc-wide' : 'cc-field'}>
        <label className="lh-label" htmlFor={id}>{LABELS[field]}</label>
        {options.rows ? <textarea {...shared} rows={options.rows} /> : <input {...shared} type="text" inputMode={options.mode} />}
        {note(`${id}-note`, errors[field], hint, missing)}
        {conflicts[field]}
      </div>
    );
  };

  const list = (field: 'phones' | 'emails' | 'otherLinks', singular: string, mode: 'tel' | 'email' | 'url') => {
    const entries = value[field] as (string | { number: string; label: string })[];
    const read = (entry: (typeof entries)[number]) => (typeof entry === 'string' ? entry : entry.number);
    const update = (next: typeof entries) => set(field, next as never);
    const missing = Boolean(scan) && !entries.length && field !== 'otherLinks';
    return (
      <fieldset className="cc-field cc-wide">
        <legend className="lh-label">{LABELS[field]}</legend>
        {entries.map((entry, i) => {
          const id = `${base}-${field}-${i}`;
          const error = errors[`${field}.${i}`];
          const hint = hintFor(field, read(entry));
          const change = (v: string) => update(entries.map((e, n) => (n !== i ? e : typeof e === 'string' ? v : { ...e, number: v })));
          return (
            <div key={i} className="cc-list-row">
              <div className="cc-list-inputs">
                <input id={id} className={`lh-input ${tone(error, hint, false)}`} type="text" inputMode={mode} value={read(entry)} aria-label={`${singular} ${i + 1}`} aria-invalid={Boolean(error)} aria-describedby={`${id}-note`} autoComplete="off" onChange={(e) => change(e.target.value)} />
                {typeof entry !== 'string' && (
                  <select className="lh-select cc-phone-label" value={entry.label} aria-label={`Type of phone ${i + 1}`} onChange={(e) => update(entries.map((x, n) => (n === i && typeof x !== 'string' ? { ...x, label: e.target.value } : x)))}>
                    {[...new Set([...PHONE_LABELS, entry.label])].map((l) => <option key={l} value={l}>{l ? l[0]!.toUpperCase() + l.slice(1) : 'No type'}</option>)}
                  </select>
                )}
                <button type="button" className="cc-icon-btn" aria-label={`Remove ${singular.toLowerCase()} ${i + 1}`} onClick={() => update(entries.filter((_, n) => n !== i))}><i className="bi bi-trash3" aria-hidden /></button>
              </div>
              {note(`${id}-note`, error, hint, false)}
            </div>
          );
        })}
        {missing && <p className="cc-field-missing">Not found on the card</p>}
        {entries.length < 15 && (
          <button type="button" className="cc-add" onClick={() => update([...entries, field === 'phones' ? { number: '', label: '' } : ''])}><i className="bi bi-plus-lg" aria-hidden /> Add {singular.toLowerCase()}</button>
        )}
      </fieldset>
    );
  };

  return (
    <div className="cc-form">
      {text('fullName')}{text('company')}{text('designation')}{text('department')}
      {list('phones', 'Phone number', 'tel')}
      {list('emails', 'Email address', 'email')}
      {text('website', { mode: 'url' })}{text('linkedin', { mode: 'url' })}
      {text('address', { rows: 2, wide: true })}
      {text('city')}{text('state')}{text('country')}
      <div className="cc-field">
        <label className="lh-label" htmlFor={`${base}-category`}>{LABELS.category}</label>
        <select id={`${base}-category`} className="lh-select" value={value.category} onChange={(e) => set('category', e.target.value)}>
          <option value="">No category</option>
          {[...new Set([...categories, value.category].filter(Boolean))].map((c) => <option key={c}>{c}</option>)}
        </select>
      </div>
      {list('otherLinks', 'Link', 'url')}
      {text('additionalInfo', { rows: 3, wide: true })}
    </div>
  );
}
