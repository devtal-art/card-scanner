import { useEffect, useState } from 'react';
import { ApiError, get, post, put } from '../api';
import { ActivityList, type ActivityRow } from '../components/ActivityList';
import type { Page, Role, User } from '../types';
import { Action, Alert, Badge, Card, Loaded, Modal, PageHeader, Pager, useLoad, useSession, useToast, when } from '../ui';

interface SettingsData { categories: string[]; phoneRegion?: string; ocr?: { ok: boolean; engine?: string } }
type TeamUser = User & { active: boolean; lastLoginAt: string | null };

export function SettingsPage() {
  const { user } = useSession();
  const settings = useLoad(() => get<SettingsData>('/settings'), []);
  return (
    <>
      <PageHeader icon="bi-gear" title="Settings" />
      <InstallApp />
      <Password />
      {user.role === 'admin' && <Loaded from={settings}>{(s) => (
        <>
          <Team />
          <Categories start={s.categories} />
          <Card title="Text reading" icon="bi-card-text">
            {s.ocr?.ok ? <dl className="cc-facts is-narrow">
              <div><dt>Status</dt><dd><Badge tone="success" icon="bi-check-circle">Running</Badge></dd></div><div><dt>Engine</dt><dd>{s.ocr.engine}</dd></div>
              <div><dt>Phone numbers without a country code</dt><dd>Read as {s.phoneRegion?.split(',').join(' or ')}, unless the card shows another country</dd></div>
            </dl> : <Alert tone="danger">The text reading service is not running. New cards will wait until it starts.</Alert>}
          </Card>
          <Activity />
        </>
      )}</Loaded>}
    </>
  );
}

interface InstallEvent extends Event { prompt: () => Promise<void> }
let installEvent: InstallEvent | null = null;
window.addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); installEvent = event as InstallEvent; window.dispatchEvent(new Event('installable')); });

function InstallApp() {
  const [event, setEvent] = useState(installEvent);
  useEffect(() => {
    const update = () => setEvent(installEvent);
    window.addEventListener('installable', update);
    return () => window.removeEventListener('installable', update);
  }, []);
  if (matchMedia('(display-mode: standalone)').matches) return null;
  const apple = /iPhone|iPad/.test(navigator.userAgent);
  if (!event && !apple) return null;
  return (
    <Card title="Install the app" icon="bi-phone">
      <p>Put CardCapture on your home screen. It opens faster and can take photos without a connection.</p>
      {event ? <Action icon="bi-download" run={async () => { await event.prompt(); installEvent = null; setEvent(null); }}>Install CardCapture</Action> : <p>In Safari, tap <i className="bi bi-box-arrow-up" aria-label="Share" /> and then <strong>Add to Home Screen</strong>.</p>}
    </Card>
  );
}

function Password() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const toast = useToast();
  const save = async () => {
    try {
      await post('/auth/password', { current, next });
      setCurrent(''); setNext(''); setErrors({});
      toast('Password changed. Other devices have been signed out.');
    } catch (error) {
      if (error instanceof ApiError) setErrors(error.fields);
      throw error;
    }
  };
  return (
    <Card title="Your password" icon="bi-key">
      <div className="cc-form">
        <Field id="current" label="Current password" type="password" value={current} set={setCurrent} error={errors.current} autoComplete="current-password" />
        <Field id="next" label="New password" type="password" value={next} set={setNext} error={errors.next} hint="At least 10 characters" autoComplete="new-password" />
      </div>
      <Action variant="secondary" disabled={!current || !next} run={save}>Change password</Action>
    </Card>
  );
}

function Field({ id, label, value, set, type = 'text', error, hint, autoComplete = 'off' }: { id: string; label: string; value: string; set: (v: string) => void; type?: string; error?: string; hint?: string; autoComplete?: string }) {
  return (
    <div className="cc-field"><label className="lh-label" htmlFor={id}>{label}</label><input id={id} type={type} className={`lh-input ${error ? 'cc-has-error' : ''}`} value={value} autoComplete={autoComplete} aria-invalid={Boolean(error)} aria-describedby={`${id}-note`} onChange={(e) => set(e.target.value)} />
      {(error || hint) && <p id={`${id}-note`} className={error ? 'cc-field-error' : 'lh-form-hint'}>{error ?? hint}</p>}</div>
  );
}

function Categories({ start }: { start: string[] }) {
  const [text, setText] = useState(start.join('\n'));
  const toast = useToast();
  return (
    <Card title="Contact categories" icon="bi-tags">
      <div className="cc-field"><label className="lh-label" htmlFor="categories">One category per line</label><textarea id="categories" className="lh-textarea" rows={6} value={text} onChange={(e) => setText(e.target.value)} /></div>
      <p className="lh-form-hint">Removing a category does not change contacts that already use it.</p>
      <Action variant="secondary" run={async () => { await put('/settings', { categories: text.split('\n').map((c) => c.trim()).filter(Boolean) }); toast('Categories saved'); }}>Save categories</Action>
    </Card>
  );
}

function Team() {
  const { user } = useSession();
  const team = useLoad(() => get<TeamUser[]>('/users'), []);
  const [editing, setEditing] = useState<TeamUser | 'new' | null>(null);
  return (
    <Card title="Team" icon="bi-people" actions={<Action small icon="bi-person-plus" run={() => setEditing('new')}>Add user</Action>}>
      <Loaded from={team}>{(people) => (
        <div className="lh-table-wrapper cc-stack"><table className="lh-table">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last signed in</th><th><span className="cc-sr">Actions</span></th></tr></thead>
          <tbody>{people.map((p) => (
            <tr key={p.id}><td data-label="" className="cc-primary">{p.name}{p.id === user.id && <span className="cc-muted"> (you)</span>}</td><td data-label="Email" className="cc-break">{p.email}</td><td data-label="Role">{p.role === 'admin' ? 'Admin' : 'Team member'}</td>
              <td data-label="Status">{p.active ? <Badge tone="success">Active</Badge> : <Badge tone="muted">Deactivated</Badge>}</td><td data-label="Last signed in">{when(p.lastLoginAt)}</td><td data-label=""><Action small variant="secondary" icon="bi-pencil" run={() => setEditing(p)}>Edit</Action></td></tr>
          ))}</tbody>
        </table></div>
      )}</Loaded>
      {editing && <EditUser person={editing === 'new' ? null : editing} self={editing !== 'new' && editing.id === user.id} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void team.reload(); }} />}
    </Card>
  );
}

function EditUser({ person, self, onClose, onSaved }: { person: TeamUser | null; self: boolean; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(person?.name ?? '');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>(person?.role ?? 'member');
  const [password, setPassword] = useState('');
  const [active, setActive] = useState(person?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const toast = useToast();
  const save = async () => {
    try {
      if (person) await put(`/users/${person.id}`, { name, role, active, ...(password && { password }) });
      else await post('/users', { name, email, role, password });
      toast(person ? 'User saved' : `${name} can now sign in`);
      onSaved();
    } catch (error) {
      if (error instanceof ApiError) setErrors(error.fields);
      throw error;
    }
  };
  return (
    <Modal title={person ? `Edit ${person.name}` : 'Add user'} onClose={onClose}>
      <div className="cc-form is-single">
        <Field id="user-name" label="Name" value={name} set={setName} error={errors.name} />
        {!person && <Field id="user-email" label="Email address" value={email} set={setEmail} error={errors.email} />}
        <div className="cc-field"><label className="lh-label" htmlFor="user-role">Role</label><select id="user-role" className="lh-select" value={role} disabled={self} onChange={(e) => setRole(e.target.value as Role)}><option value="member">Team member</option><option value="admin">Admin</option></select><p className="lh-form-hint">{self ? 'Ask another admin to change your role.' : role === 'admin' ? 'Can also archive contacts, delete contacts, manage users and settings, and see all scans.' : 'Can scan, edit and export contacts, and see their own scans.'}</p></div>
        <Field id="user-password" label={person ? 'New password (leave empty to keep it)' : 'Password'} type="password" value={password} set={setPassword} error={errors.password} hint="At least 10 characters" autoComplete="new-password" />
        {person && !self && <label className="cc-check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Can sign in</label>}
      </div>
      <div className="cc-actions"><Action variant="secondary" run={onClose}>Cancel</Action><Action run={save}>{person ? 'Save user' : 'Add user'}</Action></div>
    </Modal>
  );
}

function Activity() {
  const [page, setPage] = useState(1);
  const log = useLoad(() => get<Page & { activity: ActivityRow[] }>(`/activity?page=${page}&pageSize=20`), [page]);
  return <Card title="Activity log" icon="bi-list-check"><Loaded from={log}>{(d) => <><ActivityList rows={d.activity} links /><Pager {...d} go={setPage} /></>}</Loaded></Card>;
}
