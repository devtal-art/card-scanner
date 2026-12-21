import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, get, query } from '../api';
import type { Page, ScanRow } from '../types';
import { Action, cardTypeLabel, Empty, Loaded, PageHeader, Pager, SCAN_STATUS, StatusBadge, useLoad, useSession, useToast, when } from '../ui';
import { Thumb } from './DashboardPage';

const GROUPS: [string, string][] = [
  ['', 'All'], ['review_required,duplicate_review', 'Needs review'], ['draft,processing', 'In progress'], ['approved,saved', 'Saved'], ['failed', 'Failed'],
];

/** Asks first, because this cannot be undone. Returns whether it was deleted. */
export async function deleteScan(scan: { id: string; contactId: string | null }): Promise<boolean> {
  if (!window.confirm(`Permanently delete scan ${scan.id} and its photos?${scan.contactId ? ' The saved contact stays. To remove that too, delete the contact instead.' : ''}`)) return false;
  await api(`/scans/${scan.id}`, 'DELETE');
  return true;
}

export function HistoryPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [status, person, page] = [params.get('status') ?? '', params.get('userId') ?? '', Number(params.get('page')) || 1];
  const set = (next: Record<string, string | number>) => setParams(new URLSearchParams(query({ status, userId: person, ...next })), { replace: true });
  const address = `/scans?${query({ status, userId: person, page })}`;
  const list = useLoad(() => get<Page & { scans: ScanRow[] }>(address), [address], address);
  const people = useLoad(() => (user.role === 'admin' ? get<{ id: string; name: string }[]>('/users/names') : Promise.resolve([])), [user.role], 'people');
  return (
    <>
      <PageHeader icon="bi-clock-history" title="Scan History" desc={user.role === 'admin' ? 'Every card scanned by the team.' : 'Every card you have scanned.'} />
      <div className="cc-filter-main cc-history-filters">
        <div className="lh-dash-filters" role="group" aria-label="Filter by status">{GROUPS.map(([value, label]) => <button key={value} type="button" className={`lh-dash-chip ${value === status ? 'is-active' : ''}`} aria-pressed={value === status} onClick={() => set({ status: value })}>{label}</button>)}</div>
        <select className="lh-select" aria-label="Exact status" value={status in SCAN_STATUS ? status : ''} onChange={(e) => set({ status: e.target.value })}><option value="">Any status</option>{Object.entries(SCAN_STATUS).map(([value, [label]]) => <option key={value} value={value}>{label}</option>)}</select>
        {user.role === 'admin' && <select className="lh-select" aria-label="Scanned by" value={person} onChange={(e) => set({ userId: e.target.value })}><option value="">Anyone</option>{people.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
      </div>
      <Loaded from={list}>{(data) => (data.scans.length ? (
        <>
          <div className="lh-table-wrapper cc-stack cc-contacts">
            <table className="lh-table">
              <thead><tr><th>Card</th><th>Scan ID</th><th>Name</th><th>Company</th><th>Card type</th><th>Scanned by</th><th>Scanned</th><th>Status</th><th>Contact</th><th><span className="cc-sr">Actions</span></th></tr></thead>
              <tbody>{data.scans.map((s) => (
                <tr key={s.id} className="cc-clickable" onClick={(e) => { if (!(e.target as HTMLElement).closest('a, button')) navigate(`/scans/${s.id}`); }}>
                  <td data-label="" className="cc-thumb-cell"><Thumb src={s.thumbnail} /></td>
                  <td data-label="Scan ID" className="cc-id"><Link to={`/scans/${s.id}`}>{s.id}</Link></td>
                  <td data-label="Name">{s.name}</td><td data-label="Company">{s.company}</td><td data-label="Card type">{cardTypeLabel(s.cardType)}</td><td data-label="Scanned by">{s.by}</td>
                  <td data-label="Scanned" className="cc-nowrap">{when(s.createdAt)}</td>
                  <td data-label="Status"><StatusBadge status={s.status} />{s.error && <small className="cc-field-error">{s.error}</small>}</td>
                  <td data-label="Contact" className="cc-id">{s.contactId && <><Link to={`/contacts/${s.contactId}`}>{s.contactId}</Link>{s.decision === 'update' && <small className="cc-muted"> updated</small>}</>}</td>
                  <td data-label="">{(user.role === 'admin' || !s.contactId) && <Action small variant="secondary" icon="bi-trash3" className="cc-icon-action" run={async () => { if (await deleteScan(s)) { toast('Card deleted'); await list.reload(); } }}><span className="cc-sr">Delete</span></Action>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <Pager {...data} go={(p) => set({ page: p })} />
        </>
      ) : <Empty icon="bi-clock-history">{status || person ? 'No scans match these filters.' : <>No scans yet. <Link to="/scan">Scan a business card</Link></>}</Empty>)}</Loaded>
    </>
  );
}
