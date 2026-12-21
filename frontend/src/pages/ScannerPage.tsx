import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError } from '../api';
import { Camera } from '../components/Camera';
import { PhotoSlot } from '../components/PhotoSlot';
import { removeCapture, saveCapture, uploadCapture, useCaptures, type Capture, type Photo } from '../offline';
import type { CardType, Side } from '../types';
import { Action, Alert, Card, cardTypeLabel, PageHeader, useSession, useToast, when } from '../ui';

const TYPES: { type: CardType; icon: string; desc: string }[] = [
  { type: 'single', icon: 'bi-person-vcard', desc: 'All the details are on the front.' },
  { type: 'double', icon: 'bi-layers', desc: 'Front and back are combined into one contact.' },
];

export function Steps({ at }: { at: number }) {
  return (
    <ol className="cc-steps" aria-label="Progress">
      {['Card type', 'Photos', 'Read card', 'Review', 'Save'].map((label, i) => (
        <li key={label} className={i < at ? 'is-done' : i === at ? 'is-now' : ''} aria-current={i === at ? 'step' : undefined}>
          <span className="lh-step-num">{i < at ? <i className="bi bi-check-lg" aria-hidden /> : i + 1}</span><span>{label}</span>
        </li>
      ))}
    </ol>
  );
}

export function ScannerPage() {
  const { user } = useSession();
  const [cardType, setCardType] = useState<CardType | null>(null);
  const [photos, setPhotos] = useState<Partial<Record<Side, Photo>>>({});
  const [camera, setCamera] = useState<Side | null>(null);
  const [sending, setSending] = useState(false);
  // Kept between tries, so pressing Read card again never makes a second scan.
  const captureId = useRef('');
  const toast = useToast();
  const navigate = useNavigate();

  const sides: Side[] = cardType === 'double' ? ['front', 'back'] : ['front'];
  const missing = sides.filter((s) => !photos[s]);
  const setPhoto = useCallback((side: Side, photo: Photo | undefined) => setPhotos((all) => ({ ...all, [side]: photo })), []);

  // Photos that have not been sent would be lost by closing the tab.
  const unsent = Object.values(photos).some(Boolean) && !sending;
  useEffect(() => {
    if (!unsent) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsent]);

  const send = async () => {
    captureId.current ||= crypto.randomUUID?.() ?? fallbackId();
    const capture: Capture = { id: captureId.current, userId: user.id, cardType: cardType!, photos: Object.fromEntries(sides.map((s) => [s, photos[s]])), createdAt: Date.now(), problem: '' };
    setSending(true);
    try {
      await saveCapture(capture); // kept on the device first, so nothing is lost if the upload stops half-way
      navigate(`/scans/${await uploadCapture(capture.id)}`);
    } catch (error) {
      setSending(false);
      if (error instanceof ApiError && !error.offline) throw error;
      setPhotos({});
      setCardType(null);
      captureId.current = '';
      toast('Saved on this device. It will upload when you are back online.', 'info');
    }
  };

  return (
    <>
      <PageHeader icon="bi-camera" title="Scan Business Card" desc="Take a photo or upload one. Nothing is saved to contacts until you approve it." />
      <Steps at={sending ? 2 : cardType ? 1 : 0} />
      <Waiting userId={user.id} />
      <Card title="What kind of card is it?" icon="bi-card-heading">
        <div className="cc-types" role="radiogroup" aria-label="Card type">
          {TYPES.map(({ type, icon, desc }) => (
            <button key={type} type="button" role="radio" aria-checked={cardType === type} className={`cc-type ${cardType === type ? 'is-active' : ''}`} onClick={() => { if (type !== cardType) captureId.current = ''; setCardType(type); }} disabled={sending}>
              <i className={`bi ${icon}`} aria-hidden /><span><strong>{cardTypeLabel(type)} card</strong><span>{desc}</span></span>
            </button>
          ))}
        </div>
      </Card>
      {cardType && (
        <Card title={cardType === 'double' ? 'Add both sides' : 'Add a photo'} icon="bi-images">
          <div className={`cc-slots ${cardType === 'double' ? 'is-double' : ''}`}>
            {sides.map((side) => (
              <PhotoSlot key={side} side={side} title={cardType === 'double' ? `${side === 'front' ? 'Front' : 'Back'} of card` : 'Front of card'} photo={photos[side]}
                onPhoto={(p) => setPhoto(side, p)} onRemove={() => setPhoto(side, undefined)} onCamera={() => setCamera(side)} />
            ))}
          </div>
          <div className="cc-actions cc-submit">
            {missing.length > 0 && <span className="cc-muted">Add {cardType === 'double' && missing.length === 2 ? 'both photos' : cardType === 'double' ? `the ${missing[0]}` : 'a photo'} to continue</span>}
            <Action run={send} icon="bi-card-text" disabled={missing.length > 0} className="lh-btn-lg">Read card</Action>
          </div>
        </Card>
      )}
      {camera && <Camera side={camera} sides={camera === 'front' && !photos.back ? sides : [camera]} onPhoto={(side, blob) => setPhoto(side, { blob, source: 'camera' })} onClose={() => setCamera(null)} />}
    </>
  );
}

/** randomUUID only exists on HTTPS and localhost. */
export function fallbackId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function Waiting({ userId }: { userId: string }) {
  const captures = useCaptures(userId);
  const navigate = useNavigate();
  if (!captures.length) return null;
  return (
    <Card title={`Waiting to upload (${captures.length})`} icon="bi-cloud-upload">
      <Alert tone="info">These photos are stored only on this device. They upload by themselves while CardCapture is open and online.</Alert>
      <ul className="cc-waiting">
        {captures.map((c) => (
          <li key={c.id}>
            <span className="cc-grow"><strong>{cardTypeLabel(c.cardType)} card</strong><span className="cc-muted">Taken {when(new Date(c.createdAt).toISOString())}</span>{c.problem && <span className="cc-field-error">{c.problem}</span>}</span>
            <Action small variant="secondary" icon="bi-cloud-upload" run={async () => navigate(`/scans/${await uploadCapture(c.id)}`)}>Upload now</Action>
            <Action small variant="secondary" icon="bi-trash3" run={() => { if (window.confirm('Delete these photos? They have not been uploaded.')) return removeCapture(c.id); }}>Delete</Action>
          </li>
        ))}
      </ul>
    </Card>
  );
}
