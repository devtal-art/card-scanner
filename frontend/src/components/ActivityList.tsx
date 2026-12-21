import { Link } from 'react-router';
import type { FieldName, Fields } from '../types';
import { Empty, when } from '../ui';
import { LABELS, showValue } from './ContactForm';

export interface ActivityRow { id: string; by: string; action: string; entity: string; entityId: string; details: Record<string, unknown>; at: string }

const TEXT: Record<string, string> = {
  'contact.created': 'Created a contact', 'contact.updated': 'Updated a contact', 'contact.archived': 'Archived a contact', 'contact.restored': 'Restored a contact', 'contacts.exported': 'Exported contacts',
  'scan.created': 'Started a scan', 'scan.approved': 'Approved a scan', 'scan.duplicate_cancelled': 'Put off a duplicate decision',
  'contact.deleted': 'Deleted a contact', 'scan.deleted': 'Deleted a scan', 'settings.updated': 'Changed settings',
  'user.created': 'Added a user', 'user.updated': 'Changed a user', 'auth.login': 'Signed in', 'auth.password_changed': 'Changed their password',
};

export function ActivityList({ rows, links }: { rows: ActivityRow[]; links?: boolean }) {
  if (!rows.length) return <Empty icon="bi-list-check">Nothing recorded yet.</Empty>;
  return (
    <ul className="cc-activity">
      {rows.map((r) => {
        const changes = r.details.changes as Record<FieldName, { from: Fields[FieldName]; to: Fields[FieldName] }> | undefined;
        return (
          <li key={r.id}>
            <div><strong>{TEXT[r.action] ?? r.action}</strong>{links && r.entity === 'contact' && r.entityId && <Link to={`/contacts/${r.entityId}`}>{r.entityId}</Link>}{links && r.entity === 'scan' && <Link to={`/scans/${r.entityId}`}>{r.entityId}</Link>}<span className="cc-muted">{r.by}, {when(r.at)}</span></div>
            {changes && <ul>{Object.entries(changes).map(([field, c]) => <li key={field}><span>{LABELS[field as FieldName] ?? field}:</span> <del>{showValue(c.from).replaceAll('\n', ', ') || 'empty'}</del> <i className="bi bi-arrow-right" aria-label="changed to" /> <ins>{showValue(c.to).replaceAll('\n', ', ') || 'empty'}</ins></li>)}</ul>}
          </li>
        );
      })}
    </ul>
  );
}
