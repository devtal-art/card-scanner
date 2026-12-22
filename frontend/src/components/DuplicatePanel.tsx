import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { deleteScan } from '../pages/HistoryPage';
import { ApiError, get, post } from '../api';
import type { FieldName, Fields, Match, Scan } from '../types';
import { Action, Badge, Card, Loaded, onDay, useLoad, useToast } from '../ui';
import { FIELD_ORDER, LABELS, showValue } from './ContactForm';

type Choice = 'old' | 'new' | 'both';
const isList = (field: FieldName) => ['phones', 'emails', 'otherLinks'].includes(field);
const digits = (value: string) => value.replace(/\D/g, '').slice(-9);
const sameValue = (field: FieldName, a: string, b: string) => (field === 'phones'
  ? a.split('\n').map(digits).sort().join() === b.split('\n').map(digits).sort().join() : a.trim().toLowerCase() === b.trim().toLowerCase());

function Compare({ scan, match, scanned, onDone, onStale }: { scan: Scan; match: Match; scanned: Fields; onDone: (scan: Scan) => void; onStale: () => void }) {
  const rows = useMemo(() => FIELD_ORDER.flatMap((field) => {
    const [before, after] = [showValue(match.contact[field]), showValue(scanned[field])];
    return !before && !after ? [] : [{ field, before, after, same: sameValue(field, before, after) }];
  }), [match, scanned]);
  // Nothing that exists is replaced unless the user picks it: only gaps are filled by default.
  const [choices, setChoices] = useState<Partial<Record<FieldName, Choice>>>(() => Object.fromEntries(
    rows.filter((r) => !r.same).map((r) => [r.field, !r.before ? 'new' : r.after && isList(r.field) ? 'both' : 'old'])));
  const differing = rows.filter((r) => !r.same);
  const toast = useToast();

  const save = async () => {
    try {
      const done = await post<Scan>(`/scans/${scan.id}/duplicate-decision`, { action: 'update', contactId: match.contactId, contactRev: match.contact.rev, choices });
      toast(`${match.contact.fullName || match.contact.company} was updated`);
      onDone(done);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'stale') onStale();
      throw error;
    }
  };

  return (
    <>
      <div className="lh-table-wrapper cc-compare">
        <table className="lh-table">
          <thead><tr><th scope="col">Field</th><th scope="col">Current contact</th><th scope="col">This scan</th><th scope="col">Keep</th></tr></thead>
          <tbody>
            {rows.map(({ field, before, after, same }) => {
              const choice = choices[field] ?? 'old';
              return (
                <tr key={field} className={same ? 'cc-same' : ''}>
                  <th scope="row">{LABELS[field]}</th>
                  <td data-label="Current" className={!same && choice !== 'new' ? 'cc-kept' : ''}>{before || <span className="cc-muted">Empty</span>}</td>
                  <td data-label="This scan" className={!same && choice !== 'old' ? 'cc-kept' : ''}>{after || <span className="cc-muted">Empty</span>}</td>
                  <td data-label="Keep">
                    {same ? <span className="cc-muted">Same</span> : (
                      <select className="lh-select" value={choice} aria-label={`Which ${LABELS[field].toLowerCase()} to keep`} onChange={(e) => setChoices({ ...choices, [field]: e.target.value as Choice })}>
                        <option value="old">Current</option>
                        <option value="new">{after ? 'This scan' : 'Clear it'}</option>
                        {isList(field) && before && after && <option value="both">Both</option>}
                      </select>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!differing.length && <p className="cc-muted">Every detail is the same. Updating only links this scan to the contact.</p>}
      <Action run={save} icon="bi-person-check">Update this contact</Action>
    </>
  );
}

/** The card may be someone already saved: keep it as a new contact, remove it, or (less often) update the existing one. */
export function DuplicatePanel({ scan, onDone }: { scan: Scan; onDone: (scan: Scan) => void }) {
  const found = useLoad(() => get<{ scanned: Fields; matches: Match[] }>(`/scans/${scan.id}/duplicates`), [scan.id]);
  const [selected, setSelected] = useState<string>();
  const [updating, setUpdating] = useState(false);
  const toast = useToast();
  const navigate = useNavigate();
  const decide = (action: 'create' | 'cancel') => async () => {
    const done = await post<Scan>(`/scans/${scan.id}/duplicate-decision`, { action });
    if (action === 'create') toast('Kept as a new contact');
    onDone(done);
  };
  const remove = async () => {
    if (!(await deleteScan(scan))) return;
    toast('Card removed. Nothing was saved.');
    navigate('/scan', { replace: true });
  };
  return (
    <Loaded from={found}>{({ scanned, matches }) => {
      const match = matches.find((m) => m.contactId === selected) ?? matches[0];
      return (
        <>
          <Card className="cc-duplicate">
            <div className="cc-duplicate-head">
              <i className="bi bi-people-fill" aria-hidden />
              <div>
                <h2>{matches.length ? 'Already in your contacts?' : 'The matching contact was removed'}</h2>
                <p>{matches.length ? 'This card looks like someone you have already saved. Nothing has been saved yet.' : 'You can keep this card as a new contact.'}</p>
              </div>
            </div>
            {matches.length > 0 && (
              <ul className="cc-duplicate-list">
                {matches.map((m) => (
                  <li key={m.contactId}>
                    <Link to={`/contacts/${m.contactId}`} target="_blank"><strong>{m.contact.fullName || m.contact.company}</strong></Link>
                    <span>{[m.contact.fullName && m.contact.company, m.contact.designation].filter(Boolean).join(', ') || 'No company'}</span>
                    <span className="cc-muted">{[...m.contact.phones.map((p) => p.number), ...m.contact.emails].slice(0, 2).join(' · ')}</span>
                    <Badge tone={m.priority <= 3 ? 'warning' : 'muted'}>{m.reason}</Badge>
                  </li>
                ))}
              </ul>
            )}
            <div className="cc-actions cc-duplicate-actions">
              <Action run={decide('create')} icon="bi-person-plus">Keep as new contact</Action>
              <Action run={remove} variant="danger" icon="bi-trash3">Remove this card</Action>
            </div>
            <div className="cc-duplicate-more">
              {match && <button type="button" className="cc-link" aria-expanded={updating} onClick={() => setUpdating(!updating)}>{updating ? 'Hide' : 'Update the existing contact instead'}</button>}
              <Action run={decide('cancel')} variant="outline" small>Back to the details</Action>
            </div>
          </Card>
          {match && updating && (
            <Card title={matches.length > 1 ? `Update one of ${matches.length} contacts` : 'Update the existing contact'} icon="bi-person-check">
              <div className="cc-matches" role="radiogroup" aria-label="Possible matches">
                {matches.map((m) => (
                  <button key={m.contactId} type="button" role="radio" aria-checked={m === match} className={`cc-match ${m === match ? 'is-active' : ''}`} onClick={() => setSelected(m.contactId)}>
                    <strong>{m.contact.fullName || m.contact.company}</strong>
                    <span>{[m.contact.fullName && m.contact.company, m.contact.designation].filter(Boolean).join(', ') || 'No company'}</span>
                    <Badge tone={m.priority <= 3 ? 'warning' : 'muted'}>{m.reason}</Badge>
                    <small>{m.contactId}, updated {onDay(m.contact.updatedAt)}</small>
                  </button>
                ))}
              </div>
              <Compare key={`${match.contactId}-${match.contact.rev}`} scan={scan} match={match} scanned={scanned} onDone={onDone} onStale={found.reload} />
            </Card>
          )}
        </>
      );
    }}</Loaded>
  );
}
