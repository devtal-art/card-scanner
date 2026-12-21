import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { BASE, get, query } from '../api';
import type { Contact, Page } from '../types';
import { Action, Badge, Empty, Loaded, onDay, PageHeader, Pager, useLoad, useSession, useToast } from '../ui';
import { deleteContacts } from './ContactPage';

const FILTERS = ['search', 'userId', 'from', 'to', 'company', 'category', 'cardType', 'status', 'sort'] as const;
const MAX_SELECTED = 500;
const day = (value: string | null, add = 0) => {
  if (!value) return undefined;
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y!, m! - 1, d! + add).toISOString(); // whole days in the user's own time zone
};

export function ContactsPage() {
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const value = (name: string) => params.get(name) ?? '';
  const [text, setText] = useState({ search: value('search'), company: value('company') });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set()); // kept while moving between pages
  const toast = useToast();
  const [more, setMore] = useState(FILTERS.some((f) => f !== 'search' && f !== 'sort' && params.has(f)));
  // Starts from the address bar, not from this render, so a delayed search never undoes a newer filter.
  const set = (name: string, next: string) => setParams(() => { const n = new URLSearchParams(window.location.search); if (next) n.set(name, next); else n.delete(name); if (name !== 'page') n.delete('page'); return n; }, { replace: true });

  // Wait for a pause in typing before searching.
  useEffect(() => {
    const timer = setTimeout(() => { for (const f of ['search', 'company'] as const) if (text[f].trim() !== (new URLSearchParams(window.location.search).get(f) ?? '')) set(f, text[f].trim()); }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const filters = query({ ...Object.fromEntries(FILTERS.map((f) => [f, value(f)])), from: day(params.get('from')), to: day(params.get('to'), 1) });
  const address = `/contacts?${filters}&page=${value('page') || 1}`;
  const list = useLoad(() => get<Page & { contacts: Contact[] }>(address), [address], address);
  const options = useLoad(() => Promise.all([get<{ id: string; name: string }[]>('/users/names'), get<string[]>('/categories')]), [], 'contact filters');
  const [people, categories] = options.data ?? [[], []];
  const filtered = FILTERS.some((f) => f !== 'sort' && params.has(f));
  const clear = () => { setText({ search: '', company: '' }); setParams({}, { replace: true }); };

  const choose = (ids: string[], on: boolean) => {
    const next = new Set(selected);
    for (const id of ids) if (on) next.add(id); else next.delete(id);
    if (next.size > MAX_SELECTED) toast(`You can select up to ${MAX_SELECTED} contacts at a time.`, 'danger');
    else setSelected(next);
  };
  const chosen = `${selected.size} ${selected.size === 1 ? 'contact' : 'contacts'}`;
  const removeSelected = async () => {
    if (!(await deleteContacts([...selected], chosen))) return;
    toast(`${chosen} deleted`);
    setSelected(new Set());
    await list.reload();
  };

  const select = (name: string, label: string, choices: [string, string][]) => (
    <label className="cc-filter"><span>{label}</span><select className="lh-select" value={value(name)} onChange={(e) => set(name, e.target.value)}>{choices.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
  );
  return (
    <>
      <PageHeader icon="bi-person-vcard" title="All Contacts" desc="Shared with everyone on the team." actions={<>
        <a className="lh-btn lh-btn-secondary" href={`${BASE}/contacts/export?${filters}`} download><i className="bi bi-download" aria-hidden /> Export all</a>
        {user.role === 'admin' && <Link className="lh-btn lh-btn-primary" to="/contacts/new"><i className="bi bi-person-plus" aria-hidden /> New contact</Link>}
      </>} />
      <div className="cc-filters">
        <div className="cc-filter-main">
          <div className="lh-dash-search cc-search"><i className="bi bi-search" aria-hidden /><input type="search" className="lh-input" placeholder="Search name, company, phone or email" aria-label="Search contacts" value={text.search} onChange={(e) => setText({ ...text, search: e.target.value })} /></div>
          <button type="button" className="lh-btn lh-btn-secondary" aria-expanded={more} onClick={() => setMore(!more)}><i className="bi bi-funnel" aria-hidden /> Filters</button>
          {filtered && <button type="button" className="lh-btn lh-btn-secondary" onClick={clear}>Clear</button>}
        </div>
        {more && (
          <div className="cc-filter-grid">
            {select('userId', 'Scanned by', [['', 'Anyone'], ...people.map((p): [string, string] => [p.id, p.name])])}
            <label className="cc-filter"><span>Company</span><input className="lh-input" value={text.company} onChange={(e) => setText({ ...text, company: e.target.value })} /></label>
            {select('category', 'Category', [['', 'Any category'], ...categories.map((c): [string, string] => [c, c]), ['none', 'No category']])}
            {select('cardType', 'Card type', [['', 'Any type'], ['single', 'Single-sided'], ['double', 'Double-sided'], ['none', 'Added by hand']])}
            {select('status', 'Status', [['', 'Active'], ['archived', 'Archived'], ['all', 'All']])}
            <label className="cc-filter"><span>Added from</span><input type="date" className="lh-input" value={value('from')} max={value('to')} onChange={(e) => set('from', e.target.value)} /></label>
            <label className="cc-filter"><span>Added to</span><input type="date" className="lh-input" value={value('to')} min={value('from')} onChange={(e) => set('to', e.target.value)} /></label>
            {select('sort', 'Sort by', [['', 'Newest first'], ['oldest', 'Oldest first'], ['name', 'Name'], ['company', 'Company'], ['updated', 'Last updated']])}
          </div>
        )}
      </div>
      <Loaded from={list}>{(data) => (data.contacts.length ? (
        <>
          <div className="lh-table-wrapper cc-stack cc-contacts">
            <table className="lh-table">
              <thead><tr><th className="cc-select"><label><input type="checkbox" aria-label="Select all on this page" checked={data.contacts.every((c) => selected.has(c.id))} onChange={(e) => choose(data.contacts.map((c) => c.id), e.target.checked)} /></label></th><th>Contact ID</th><th>Full name</th><th>Company</th><th>Designation</th><th>Phone</th><th>Email</th><th>Category</th><th>Scanned by</th><th>Scan date</th><th>Status</th></tr></thead>
              <tbody>
                {data.contacts.map((c) => (
                  <tr key={c.id} className={`cc-clickable ${selected.has(c.id) ? 'is-selected' : ''}`} onClick={(e) => { if (!(e.target as HTMLElement).closest('a, label')) navigate(`/contacts/${c.id}`); }}>
                    <td data-label="" className="cc-select"><label><input type="checkbox" aria-label={`Select ${c.fullName || c.company}`} checked={selected.has(c.id)} onChange={(e) => choose([c.id], e.target.checked)} /><span className="cc-phone-only" aria-hidden>Select</span></label></td>
                    <td data-label="Contact ID" className="cc-id">{c.id}</td>
                    <td data-label="" className="cc-primary"><Link to={`/contacts/${c.id}`}>{c.fullName || c.company}</Link></td>
                    <td data-label="Company">{c.company}</td>
                    <td data-label="Designation">{c.designation}</td>
                    <td data-label="Phone" className="cc-nowrap">{c.phones[0] && <a href={`tel:${c.phones[0].number.replace(/[^\d+]/g, '')}`}>{c.phones[0].number}</a>}{c.phones.length > 1 && <span className="cc-muted"> +{c.phones.length - 1}</span>}</td>
                    <td data-label="Email" className="cc-break">{c.emails[0] && <a href={`mailto:${c.emails[0]}`}>{c.emails[0]}</a>}{c.emails.length > 1 && <span className="cc-muted"> +{c.emails.length - 1}</span>}</td>
                    <td data-label="Category">{c.category}</td>
                    <td data-label="Scanned by">{c.createdBy}</td>
                    <td data-label="Scan date" className="cc-nowrap">{onDay(c.lastScannedAt ?? c.createdAt)}</td>
                    <td data-label="Status"><span className="cc-badges">{c.status === 'archived' ? <Badge tone="muted" icon="bi-archive">Archived</Badge> : <Badge tone="success">Active</Badge>}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager {...data} go={(p) => set('page', String(p))} />
          {selected.size > 0 && (
            <div className="cc-selection" role="region" aria-label="Selected contacts">
              <strong className="cc-grow">{chosen} selected</strong>
              <button type="button" className="lh-btn lh-btn-secondary cc-phone-only" onClick={() => choose(data.contacts.map((c) => c.id), true)}>Select page</button>
              <button type="button" className="lh-btn lh-btn-secondary" onClick={() => setSelected(new Set())}>Clear selection</button>
              {user.role === 'admin' && <Action variant="secondary" icon="bi-trash3" run={removeSelected}>Delete</Action>}
              <a className="lh-btn lh-btn-primary" href={`${BASE}/contacts/export?ids=${[...selected].join(',')}`} download><i className="bi bi-download" aria-hidden /> Export selected</a>
            </div>
          )}
        </>
      ) : filtered ? <Empty icon="bi-search">No contacts match. <button type="button" className="cc-link" onClick={clear}>Clear the search and filters</button></Empty>
        : <Empty icon="bi-person-vcard">No contacts yet. <Link to="/scan">Scan a business card</Link> to add the first one.</Empty>)}</Loaded>
    </>
  );
}
