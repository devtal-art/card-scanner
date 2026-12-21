import { useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, BASE, get, post, put } from '../api';
import { ActivityList, type ActivityRow } from '../components/ActivityList';
import { ContactForm, EMPTY, pickFields } from '../components/ContactForm';
import type { ContactDetail, FieldName, Fields, Match } from '../types';
import { Action, Alert, Badge, Card, cardTypeLabel, Empty, Loaded, Modal, PageHeader, useLoad, useSession, useToast, when, Zoomable } from '../ui';
import { fallbackId } from './ScannerPage';

/** Shared by editing and adding by hand: saves, and asks before creating something that looks like a duplicate. */
function Editor({ start, save, onSaved, onCancel }: { start: Fields; save: (fields: Fields, ignoreDuplicates: boolean) => Promise<ContactDetail>; onSaved: (c: ContactDetail) => void; onCancel: () => void }) {
  const [fields, setFields] = useState(start);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [matches, setMatches] = useState<Match[] | null>(null);
  const settings = useLoad(() => get<{ categories: string[] }>('/settings'), []);
  const submit = async (ignoreDuplicates: boolean) => {
    try {
      onSaved(await save(fields, ignoreDuplicates));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'duplicates') { setMatches(error.details.matches as Match[]); return; }
      if (error instanceof ApiError) setErrors(error.fields);
      throw error;
    }
  };
  const change = (next: Fields, field: FieldName) => {
    setFields(next);
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== field && !k.startsWith(`${field}.`))));
  };
  return (
    <Card title="Contact details" icon="bi-pencil-square">
      <ContactForm value={fields} onChange={change} errors={errors} categories={settings.data?.categories ?? []} />
      <div className="cc-actions cc-submit"><Action variant="secondary" run={onCancel}>Cancel</Action><Action icon="bi-check-lg" run={() => submit(false)}>Save contact</Action></div>
      {matches && (
        <Modal title="This may be a duplicate" onClose={() => setMatches(null)}>
          <p>These contacts look like the same person:</p>
          <ul className="cc-dupes">{matches.map((m) => <li key={m.contactId}><Link to={`/contacts/${m.contactId}`} target="_blank">{m.contact.fullName || m.contact.company}</Link> <Badge tone="warning">{m.reason}</Badge></li>)}</ul>
          <div className="cc-actions"><Action variant="secondary" run={() => setMatches(null)}>Go back</Action><Action run={() => submit(true)}>Save anyway</Action></div>
        </Modal>
      )}
    </Card>
  );
}

export function NewContactPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const requestId = useRef(crypto.randomUUID?.() ?? fallbackId()).current;
  return (
    <>
      <PageHeader icon="bi-person-plus" title="New contact" desc="Add someone without a business card." />
      <Editor start={EMPTY} onCancel={() => navigate('/contacts')} save={(fields, ignoreDuplicates) => post('/contacts', { requestId, fields, ignoreDuplicates })}
        onSaved={(c) => { toast('Contact saved'); navigate(`/contacts/${c.id}`, { replace: true }); }} />
    </>
  );
}

/** Asks first, because this cannot be undone. Returns whether anything was deleted. */
export async function deleteContacts(ids: string[], name: string): Promise<boolean> {
  if (!window.confirm(`Permanently delete ${name}? The details, scans and card photos are removed and cannot be recovered. Use Archive if you may need them again.`)) return false;
  await post('/contacts/delete', { ids });
  return true;
}

const webLink = (value: string) => (/^https?:\/\//i.test(value) ? value : `https://${value}`);
const isLink = (value: string) => /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(value);
const external = (value: string) => (isLink(value) ? <a href={webLink(value)} target="_blank" rel="noopener noreferrer">{value}</a> : value);

export function ContactPage() {
  const { id } = useParams();
  const { user } = useSession();
  const [editing, setEditing] = useState(false);
  const contact = useLoad(() => get<ContactDetail>(`/contacts/${id}`), [id]);
  const activity = useLoad(() => get<ActivityRow[]>(`/contacts/${id}/activity`), [id, contact.data?.rev]);
  const toast = useToast();
  const navigate = useNavigate();

  return (
    <Loaded from={contact}>{(c) => {
      const row = (label: string, value: ReactNode, show: unknown = value) => (show ? <div><dt>{label}</dt><dd>{value}</dd></div> : null);
      const archived = c.status === 'archived';
      const change = (path: 'archive' | 'restore') => async () => { contact.set(await post<ContactDetail>(`/contacts/${c.id}/${path}`)); toast(path === 'archive' ? 'Contact archived' : 'Contact restored'); };
      return (
        <>
          <PageHeader icon="bi-person-vcard" title={c.fullName || c.company} desc={[c.designation, c.fullName && c.company].filter(Boolean).join(', ') || undefined} actions={!editing && <>
            <a className="lh-btn lh-btn-secondary" href={`${BASE}/contacts/export?ids=${c.id}`} download><i className="bi bi-download" aria-hidden /> Export</a>
            {user.role === 'admin' && (archived ? <Action variant="secondary" icon="bi-arrow-counterclockwise" run={change('restore')}>Restore</Action> : <Action variant="secondary" icon="bi-archive" run={change('archive')}>Archive</Action>)}
            {user.role === 'admin' && <Action variant="secondary" icon="bi-trash3" run={async () => { if (await deleteContacts([c.id], c.fullName || c.company)) { toast('Contact deleted'); navigate('/contacts', { replace: true }); } }}>Delete</Action>}
            {!archived && <Action icon="bi-pencil" run={() => setEditing(true)}>Edit</Action>}
          </>} />
          {archived && <Alert tone="info" icon="bi-archive">This contact is archived. It is hidden from All Contacts, and nothing has been deleted.</Alert>}
          {editing ? (
            <Editor start={pickFields(c)} onCancel={() => setEditing(false)} save={(fields, ignoreDuplicates) => put(`/contacts/${c.id}`, { rev: c.rev, fields, ignoreDuplicates })}
              onSaved={(next) => { contact.set(next); setEditing(false); toast('Changes saved'); }} />
          ) : (
            <div className="cc-detail">
              <div>
                <Card title="Contact details" icon="bi-person">
                  <dl className="cc-facts">
                    {row('Phone numbers', c.phones.map((p, i) => <span key={i}><a href={`tel:${p.number.replace(/[^\d+]/g, '')}`}>{p.number}</a>{p.label && <small className="cc-muted"> {p.label}</small>}</span>), c.phones.length)}
                    {row('Email addresses', c.emails.map((e) => <span key={e}><a href={`mailto:${e}`}>{e}</a></span>), c.emails.length)}
                    {row('Department', c.department)}
                    {row('Website', external(c.website), c.website)}
                    {row('LinkedIn', external(c.linkedin), c.linkedin)}
                    {row('Address', c.address)}
                    {row('City', c.city)}{row('State', c.state)}{row('Country', c.country)}
                    {row('Other links', c.otherLinks.map((l) => <span key={l}>{external(l)}</span>), c.otherLinks.length)}
                    {row('Category', c.category)}
                    {row('Additional information', <span className="cc-pre">{c.additionalInfo}</span>, c.additionalInfo)}
                  </dl>
                </Card>
                <Card title="Scan history" icon="bi-clock-history">
                  {c.scans.length ? <div>{c.scans.map((s, i) => (
                    <div key={s.id} className="cc-scan-entry">
                      <div className="cc-grow"><strong>{s.id}</strong>{i === 0 && c.scans.length > 1 && <Badge tone="primary">Latest</Badge>}<span className="cc-muted">{s.decision === 'update' ? 'Updated this contact' : 'Created this contact'}, {cardTypeLabel(s.cardType).toLowerCase()}, by {s.by} on {when(s.createdAt)}</span></div>
                      <div className="cc-scan-images">{s.images.front && <Zoomable src={s.images.front} alt={`${s.id} front`} />}{s.images.back && <Zoomable src={s.images.back} alt={`${s.id} back`} />}</div>
                    </div>
                  ))}</div> : <Empty icon="bi-pencil">Added by hand, without a card.</Empty>}
                </Card>
                <Card title="Changes" icon="bi-list-check"><Loaded from={activity}>{(rows) => <ActivityList rows={rows} />}</Loaded></Card>
              </div>
              <div>
                <Card title="Business card" icon="bi-image">
                  {c.images.front ? <div className="cc-photos"><figure><figcaption>Front</figcaption><Zoomable src={c.images.front} alt="Front of card" /></figure>{c.images.back && <figure><figcaption>Back</figcaption><Zoomable src={c.images.back} alt="Back of card" /></figure>}</div> : <Empty icon="bi-image">No card image.</Empty>}
                </Card>
                <Card title="Record" icon="bi-info-circle">
                  <dl className="cc-facts is-narrow">
                    {row('Contact ID', c.id)}{row('Created by', c.createdBy)}{row('Created', when(c.createdAt))}{row('Updated by', c.updatedBy)}{row('Last modified', when(c.updatedAt))}
                  </dl>
                </Card>
              </div>
            </div>
          )}
        </>
      );
    }}</Loaded>
  );
}
