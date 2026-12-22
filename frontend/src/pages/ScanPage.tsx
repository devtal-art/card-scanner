import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError, get, post, put } from '../api';
import { Camera, liveCamera } from '../components/Camera';
import { ContactForm, FIELD_ORDER, fromExtraction, LABELS, pickFields } from '../components/ContactForm';
import { DuplicatePanel } from '../components/DuplicatePanel';
import { prepareFile } from '../photo';
import type { Extracted, FieldName, Fields, Scan, Side } from '../types';
import { Action, Alert, Card, cardTypeLabel, Loaded, PageHeader, StatusBadge, useLoad, useSession, useToast, when, Zoomable } from '../ui';
import { deleteScan } from './HistoryPage';
/** Where a card is: photos, reading, checking, saved. */
export function Steps({ at }: { at: number }) {
  return (
    <ol className="cc-steps" aria-label="Progress">
      {['Photos', 'Reading', 'Check', 'Saved'].map((label, i) => (
        <li key={label} className={i < at ? 'is-done' : i === at ? 'is-now' : ''} aria-current={i === at ? 'step' : undefined}>
          <span className="lh-step-num">{i < at ? <i className="bi bi-check-lg" aria-hidden /> : i + 1}</span><span>{label}</span>
        </li>
      ))}
    </ol>
  );
}

const sidesOf = (scan: Scan): Side[] => (scan.cardType === 'double' ? ['front', 'back'] : ['front']);
const EDITABLE = ['draft', 'failed', 'review_required'];

export function ScanPage() {
  const { id } = useParams();
  const scan = useLoad(() => get<Scan>(`/scans/${id}`), [id]);
  const { reload } = scan;
  const { user } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const status = scan.data?.status;

  useEffect(() => {
    if (status !== 'processing' && status !== 'approved') return;
    const timer = setInterval(reload, status === 'processing' ? 2500 : 5000); // asking more often would slow the reading down
    return () => clearInterval(timer);
  }, [status, reload]);

  return (
    <Loaded from={scan}>{(s) => (
      <>
        <PageHeader icon="bi-person-vcard" title={`Scan ${s.id}`} desc={`${cardTypeLabel(s.cardType)} card, scanned by ${s.by} on ${when(s.createdAt)}`} actions={<><StatusBadge status={s.status} />{(user.role === 'admin' || !s.contactId) && <Action small variant="secondary" icon="bi-trash3" run={async () => { if (await deleteScan(s)) { toast('Card deleted'); navigate('/history', { replace: true }); } }}>Delete</Action>}</>} />
        {s.status === 'draft' || s.status === 'processing' ? <><Steps at={s.status === 'draft' ? 0 : 1} /><Reading scan={s} onChange={scan.set} /></>
          : s.status === 'review_required' || s.status === 'failed' ? <><Steps at={2} /><Review key={`${s.id}-${s.images.front?.url}-${s.images.back?.url}`} scan={s} onChange={scan.set} /></>
            : s.status === 'duplicate_review' ? <><Steps at={2} /><DuplicatePanel scan={s} onDone={scan.set} /></>
              : <><Steps at={4} /><Saved scan={s} /></>}
      </>
    )}</Loaded>
  );
}

function Photos({ scan, onChange }: { scan: Scan; onChange?: (scan: Scan) => void }) {
  const [camera, setCamera] = useState<Side | null>(null);
  const [busy, setBusy] = useState(false);
  const inputs = useRef<Partial<Record<Side, HTMLInputElement | null>>>({});
  const toast = useToast();
  const editable = onChange && EDITABLE.includes(scan.status);

  /** Replace one side and read the card again. The other side's photo stays as it is. */
  const replace = async (side: Side, blob: Blob, source: 'camera' | 'upload') => {
    setBusy(true);
    try {
      const form = new FormData();
      form.set('side', side);
      form.set('source', source);
      form.set('image', blob, `${side}.jpg`);
      const updated = await api<Scan>(`/scans/${scan.id}/images`, 'POST', form, 120_000);
      onChange!(sidesOf(updated).every((s) => updated.images[s]) ? await post<Scan>(`/scans/${scan.id}/extract`) : updated);
    } catch (error) {
      toast((error as Error).message, 'danger');
    } finally {
      setBusy(false);
    }
  };
  const pick = async (side: Side, file: File | undefined) => {
    if (!file) return;
    await prepareFile(file).then((blob) => replace(side, blob, 'upload'), (error) => toast((error as Error).message, 'danger'));
  };
  return (
    <div className="cc-photos">
      {(editable ? (['front', 'back'] as const) : sidesOf(scan)).map((side) => {
        const image = scan.images[side];
        const title = side === 'front' ? 'Front of card' : image || !editable ? 'Back of card' : 'Back of card (optional)';
        return (
          <figure key={side}>
            <figcaption>{title}</figcaption>
            {image ? <Zoomable src={image.url} alt={title} /> : <div className="cc-no-photo">No photo</div>}
            {image?.warnings.map((w) => <p key={w.code} className="cc-field-check"><i className="bi bi-exclamation-triangle" aria-hidden /> {w.message}</p>)}
            {editable && (
              <div className="cc-slot-actions">
                {liveCamera() && <button type="button" className="lh-btn lh-btn-secondary lh-btn-sm" disabled={busy} onClick={() => setCamera(side)}><i className="bi bi-camera" aria-hidden /> {image ? 'Retake' : 'Take photo'}</button>}
                <button type="button" className="lh-btn lh-btn-secondary lh-btn-sm" disabled={busy} onClick={() => inputs.current[side]?.click()}><i className="bi bi-upload" aria-hidden /> {image ? 'Replace' : 'Upload'}</button>
                <input ref={(el) => { inputs.current[side] = el; }} type="file" accept="image/*" hidden data-testid={`replace-${side}`} onChange={(e) => { void pick(side, e.target.files?.[0]); e.target.value = ''; }} />
              </div>
            )}
          </figure>
        );
      })}
      {camera && <Camera side={camera} sides={[camera]} onPhoto={(side, blob) => void replace(side, blob, 'camera')} onClose={() => setCamera(null)} />}
    </div>
  );
}

function Reading({ scan, onChange }: { scan: Scan; onChange: (scan: Scan) => void }) {
  const complete = sidesOf(scan).every((s) => scan.images[s]);
  if (scan.status === 'processing') {
    const steps: [string, 'done' | 'now' | 'next'][] = [['Photos captured', 'done'], ['Reading the text', 'now'], ['Ready to check', 'next']];
    return (
      <div className="cc-reading-card" role="status">
        {scan.images.front && <img className="cc-reading-photo" src={scan.images.front.url} alt="The card being read" />}
        <h2>Reading your card</h2>
        <p>The details appear here when they are ready. You can scan the next card meanwhile: this one waits under Needs review.</p>
        <ul className="cc-reading-steps">
          {steps.map(([label, state]) => <li key={label} className={`is-${state}`}><span aria-hidden>{state === 'done' ? <i className="bi bi-check-lg" /> : null}</span>{label}</li>)}
        </ul>
        <div className="cc-actions"><Link className="lh-btn lh-btn-primary" to="/scan"><i className="bi bi-camera" aria-hidden /> Scan next card</Link><Link className="lh-btn cc-reading-ghost" to="/">Dashboard</Link></div>
      </div>
    );
  }
  return (
    <Card>
      <Alert tone="info">{complete ? 'The photos are ready, but the card has not been read yet.' : 'A photo is missing. Add it to continue.'}</Alert>
      <Photos scan={scan} onChange={onChange} />
      <div className="cc-actions cc-submit"><Action icon="bi-card-text" disabled={!complete} run={async () => onChange(await post<Scan>(`/scans/${scan.id}/extract`))}>Read card</Action></div>
    </Card>
  );
}

function Review({ scan, onChange }: { scan: Scan; onChange: (scan: Scan) => void }) {
  const original = useMemo(() => fromExtraction(scan), [scan]);
  const [fields, setFields] = useState<Fields>(() => (scan.review ? pickFields(scan.review.fields) : original));
  const [touched, setTouched] = useState(new Set<string>());
  const [resolved, setResolved] = useState(new Set(scan.review?.resolvedConflicts ?? []));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const categories = useLoad(() => get<string[]>('/categories'), [], 'categories');
  const form = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const conflicts = scan.extraction?.conflicts ?? [];
  const open = conflicts.filter((c) => !resolved.has(c.field));

  const change = (next: Fields, field: FieldName) => {
    setFields(next);
    setTouched((t) => new Set(t).add(field));
    setResolved((r) => new Set(r).add(field)); // typing a value settles the disagreement too
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== field && !k.startsWith(`${field}.`))));
  };
  const send = async (approve: boolean) => {
    try {
      const updated = await put<Scan>(`/scans/${scan.id}/review`, { fields, resolvedConflicts: [...resolved], approve });
      toast(approve ? (updated.status === 'duplicate_review' ? 'This person may already be saved. Choose what to do.' : 'Contact saved') : 'Changes kept. This card is still waiting under Needs review.', approve && updated.status !== 'duplicate_review' ? 'success' : 'info');
      onChange(updated);
      window.scrollTo(0, 0);
    } catch (error) {
      if (error instanceof ApiError && Object.keys(error.fields).length) {
        setErrors(error.fields);
        setTimeout(() => form.current?.querySelector<HTMLElement>('.cc-has-error, .cc-conflict.is-open')?.scrollIntoView({ block: 'center' }));
      }
      throw error;
    }
  };

  const conflictUi = Object.fromEntries(conflicts.map((c) => [c.field, (
    <div key={c.field} className={`cc-conflict ${resolved.has(c.field) ? '' : 'is-open'}`} role="radiogroup" aria-label={`${LABELS[c.field]}: front and back disagree`}>
      <p>{resolved.has(c.field) ? 'The two sides disagreed.' : 'The front and back disagree. Choose one, or type the right value.'}</p>
      {(['front', 'back'] as const).map((side) => (
        <label key={side}><input type="radio" name={`conflict-${c.field}`} checked={resolved.has(c.field) && fields[c.field] === c[side]} onChange={() => change({ ...fields, [c.field]: c[side] }, c.field)} /><span><small>{side === 'front' ? 'Front' : 'Back'}</small>{c[side]}</span></label>
      ))}
    </div>
  )]));

  return (
    <>
      {scan.status === 'failed' && <Alert tone="danger">The card could not be read: {scan.error} You can replace the photo, try again, or type the details yourself. <Action small variant="secondary" run={async () => onChange(await post<Scan>(`/scans/${scan.id}/extract`))}>Try again</Action></Alert>}
      {scan.status !== 'failed' && !Object.values(original).some((v) => v.length) && <Alert tone="warning">No text was found in the photo. Retake it, or type the details yourself.</Alert>}
      {open.length > 0 && <Alert tone="warning">The two sides of the card disagree on {open.map((c) => LABELS[c.field].toLowerCase()).join(' and ')}.</Alert>}
      <div className="cc-review">
        <div className="cc-review-photos"><Card title="Card" icon="bi-image"><Photos scan={scan} onChange={onChange} /></Card></div>
        <div ref={form}>
          <Card title="Check the details" icon="bi-pencil-square">
            <ContactForm value={fields} onChange={change} errors={errors} categories={categories.data ?? []} scan={scan} touched={touched} conflicts={conflictUi} />
          </Card>
          {scan.extraction && <HowRead scan={scan} />}
        </div>
      </div>
      <div className="cc-approve">
        <span className="cc-muted">Check the details, then save.</span>
        <Action variant="secondary" run={() => send(false)}>Later</Action>
        <Action variant="primary" icon="bi-check-lg" run={() => send(true)}>Save contact</Action>
      </div>
    </>
  );
}

/** The evidence behind each value. OCR confidence and field matching are separate measures and are never combined. */
function HowRead({ scan }: { scan: Scan }) {
  const rows = FIELD_ORDER.flatMap((field) => {
    const found = scan.extraction!.fields[field];
    return found && typeof found === 'object' ? ([] as Extracted[]).concat(found).map((item) => ({ field, item })) : [];
  });
  if (!rows.length) return null;
  const match = { strong: 'Strong', moderate: 'Moderate', weak: 'Weak' };
  return (
    <details className="cc-how">
      <summary>How each value was read</summary>
      <p className="cc-muted">OCR confidence is how sure the text reader was of the letters. Field match is how well the rules support putting that text in this field.</p>
      <div className="lh-table-wrapper"><table className="lh-table">
        <thead><tr><th>Field</th><th>Value</th><th className="num">OCR confidence</th><th>Field match</th><th>Side</th></tr></thead>
        <tbody>{rows.map(({ field, item }, i) => <tr key={i}><td>{LABELS[field]}</td><td className="cc-break">{item.value}</td><td className="num">{Math.round(item.ocrConfidence * 100)}%</td><td>{match[item.certainty]}: {item.basis}</td><td>{item.side === 'back' ? 'Back' : 'Front'}</td></tr>)}</tbody>
      </table></div>
      {scan.ocr && <p className="cc-muted">Read on this server by {scan.ocr.engine} in {scan.ocr.seconds} seconds.</p>}
    </details>
  );
}

function Saved({ scan }: { scan: Scan }) {
  const navigate = useNavigate();
  const name = scan.review?.fields.fullName || scan.review?.fields.company;
  return (
    <>
      <Card>
        <div className="cc-saved">
          <i className="bi bi-check-circle-fill" aria-hidden />
          <h2>{scan.decision === 'update' ? 'Contact updated' : 'Contact saved'}</h2>
          <p>{name}{scan.review?.approvedBy && `, approved by ${scan.review.approvedBy} on ${when(scan.review.approvedAt)}`}</p>
          <div className="cc-actions">
            <button type="button" className="lh-btn lh-btn-primary" onClick={() => navigate('/scan')}><i className="bi bi-camera" aria-hidden /> Scan another card</button>
            {scan.contactId && <Link className="lh-btn lh-btn-secondary" to={`/contacts/${scan.contactId}`}><i className="bi bi-person-vcard" aria-hidden /> View contact</Link>}
          </div>
        </div>
      </Card>
      <Card title="Card" icon="bi-image"><Photos scan={scan} /></Card>
    </>
  );
}
