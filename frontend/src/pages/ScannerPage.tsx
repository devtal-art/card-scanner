import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, ApiError, messageOf } from '../api';
import { liveCamera, useLiveCamera } from '../components/Camera';
import { removeCapture, saveCapture, sendPhoto, uploadCapture, useCaptures, type Capture, type Photo } from '../offline';
import { checkPhoto, prepareFile } from '../photo';
import type { Side } from '../types';
import { Action, Alert, cardTypeLabel, Modal, useSession, useToast, when } from '../ui';

const SIDE_LABEL: Record<Side, string> = { front: 'Front', back: 'Back' };
const newCaptureId = () => crypto.randomUUID?.() ?? fallbackId();
/** Phones and tablets. Only there does a file input open the camera app; on a computer it opens a file window. */
const touchDevice = () => window.matchMedia?.('(pointer: coarse)').matches ?? false;

/**
 * Point, shoot, save. The camera opens at once on the front of the card; the back is optional.
 * Each photo is sent as soon as it is taken, so the server reads it while the next one is taken.
 */
export function ScannerPage() {
  const { user, offline } = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const live = liveCamera();
  const camera = useLiveCamera(live);
  const [photos, setPhotos] = useState<Partial<Record<Side, Photo>>>({});
  const [aiming, setAiming] = useState<Side | null>('front');
  const [advice, setAdvice] = useState<Partial<Record<Side, string>>>({});
  const [saving, setSaving] = useState(false);
  const [showWaiting, setShowWaiting] = useState(false);
  const waiting = useCaptures(user.id);
  const gallery = useRef<HTMLInputElement>(null);
  const phoneCamera = useRef<HTMLInputElement>(null);

  // Sending in the background. Kept in refs so that a quick series of changes is sent in order.
  const captureId = useRef(newCaptureId());
  const sent = useRef<Partial<Record<Side, Photo>>>({});
  const latest = useRef(photos);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const scanId = useRef('');
  const saved = useRef(false);

  const sync = useCallback(() => {
    queue.current = queue.current.then(async () => {
      for (const side of ['front', 'back'] as const) {
        const photo = latest.current[side];
        if (photo === sent.current[side] || (!photo && !scanId.current)) continue;
        try {
          scanId.current = (await sendPhoto(captureId.current, side, photo)).id;
          sent.current[side] = photo;
        } catch {
          return; // no connection or a refusal: saving sends it again, or keeps it on this device
        }
      }
    });
  }, []);

  // Leaving without saving: nothing is kept on the server.
  useEffect(() => () => {
    if (!saved.current) void queue.current.then(() => scanId.current && api(`/scans/${scanId.current}`, 'DELETE').catch(() => {}));
  }, []);

  // Photos that have not been saved would be lost by closing the tab.
  const unsaved = Boolean(photos.front || photos.back) && !saving;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  const setPhoto = (side: Side, photo: Photo | undefined) => {
    latest.current = { ...latest.current, [side]: photo };
    setPhotos(latest.current);
    setAdvice((all) => ({ ...all, [side]: undefined }));
    if (photo) void checkPhoto(photo.blob).then((found) => setAdvice((all) => ({ ...all, [side]: found[0] })), () => {});
    sync();
  };
  const took = (side: Side, photo: Photo) => {
    setPhoto(side, photo);
    setAiming(null);
  };
  const shoot = async () => {
    if (aiming) took(aiming, { blob: await camera.still(), source: 'camera' });
  };
  const pick = async (file: File | undefined, source: Photo['source']) => {
    if (!file) return;
    try {
      took(aiming ?? (latest.current.front ? 'back' : 'front'), { blob: await prepareFile(file), source });
    } catch (error) {
      toast(messageOf(error), 'danger');
    }
  };
  /** The back comes from wherever the front came from: no second choice to make. */
  const addBack = () => {
    const front = latest.current.front;
    if (front?.source === 'upload') gallery.current!.click();
    else if (shutter) setAiming('back');
    else if (touch) phoneCamera.current!.click();
    else gallery.current!.click();
  };
  const remove = (side: Side) => {
    setPhoto(side, undefined);
    if (side === 'front') setAiming('front');
  };
  const startOver = () => {
    captureId.current = newCaptureId();
    sent.current = {};
    scanId.current = '';
    latest.current = {};
    setPhotos({});
    setAdvice({});
    setAiming('front');
  };

  const save = async () => {
    setSaving(true);
    try {
      await queue.current;
      const current = latest.current;
      const uploaded = (['front', 'back'] as const).filter((s) => current[s] && sent.current[s] === current[s]);
      const capture: Capture = {
        id: captureId.current, userId: user.id, cardType: current.back ? 'double' : 'single', photos: current, createdAt: Date.now(), problem: '', uploaded,
      };
      await saveCapture(capture); // kept on the device first, so nothing is lost if the upload stops half-way
      saved.current = true;
      try {
        navigate(`/scans/${await uploadCapture(capture.id)}`);
      } catch (error) {
        if (error instanceof ApiError && !error.offline) throw error;
        toast('Saved on this device. It will upload when you are back online.', 'info');
        saved.current = false;
        startOver();
      }
    } finally {
      setSaving(false);
    }
  };

  const target = aiming ?? 'front';
  const both = photos.front && photos.back;
  const shutter = live && !camera.problem;
  const touch = touchDevice();
  return (
    <div className="cc-scanner" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files[0], 'upload'); }}>
      <input ref={gallery} type="file" accept="image/*" hidden data-testid="gallery" onChange={(e) => { void pick(e.target.files?.[0], 'upload'); e.target.value = ''; }} />
      <input ref={phoneCamera} type="file" accept="image/*" capture="environment" hidden data-testid="phone-camera" onChange={(e) => { void pick(e.target.files?.[0], 'camera'); e.target.value = ''; }} />

      <div className="cc-scanner-top">
        <Link to="/" className="cc-scanner-pill"><i className="bi bi-grid-1x2" aria-hidden /> Dashboard</Link>
        <Link to="/contacts" className="cc-scanner-pill"><i className="bi bi-person-vcard" aria-hidden /> Saved cards</Link>
        {offline && <span className="cc-scanner-pill is-warning cc-phone-only"><i className="bi bi-wifi-off" aria-hidden /> Offline</span>}
        {waiting.length > 0 && <button type="button" className="cc-scanner-pill is-warning" onClick={() => setShowWaiting(true)}><i className="bi bi-cloud-upload" aria-hidden /> {waiting.length} waiting</button>}
        <span className="cc-grow" />
        {shutter && camera.switchCamera && <button type="button" className="cc-scanner-round" aria-label="Switch camera" onClick={camera.switchCamera}><i className="bi bi-arrow-repeat" aria-hidden /></button>}
        {shutter && camera.torch !== null && <button type="button" className="cc-scanner-round" aria-label="Torch" aria-pressed={camera.torch} onClick={() => void camera.toggleTorch()}><i className={`bi ${camera.torch ? 'bi-lightning-charge-fill' : 'bi-lightning-charge'}`} aria-hidden /></button>}
      </div>

      <div className={`cc-scanner-view ${aiming ? '' : 'is-resting'}`}>
        {live && <video ref={camera.video} playsInline muted onLoadedData={camera.onLoadedData} hidden={Boolean(camera.problem)} />}
        <span className="cc-scanner-label">{target === 'front' ? 'Front of the card' : 'Back of the card'}</span>
        {shutter ? (
          <>
            <div className="cc-guide cc-scanner-guide" aria-hidden><i /><i /><i /><i /></div>
            {aiming && <p className="cc-scanner-hint" role="status">{aiming === 'front' ? 'Fit the card inside the frame' : 'Fit the back of the card inside the frame'}</p>}
          </>
        ) : aiming && (
          <div className="cc-scanner-nocamera">
            {camera.problem && <p role="alert"><i className="bi bi-camera-video-off" aria-hidden /> {camera.problem}</p>}
            {!live && !touch && <p role="alert"><i className="bi bi-shield-lock" aria-hidden /> The browser only opens the camera on a secure link (one that starts with https://). Choose a photo of the card instead.</p>}
            {touch && <button type="button" className="lh-btn lh-btn-lg cc-scanner-go" onClick={() => phoneCamera.current!.click()}><i className="bi bi-camera" aria-hidden /> Take a photo of the {target}</button>}
            <button type="button" className={`lh-btn lh-btn-lg ${touch ? 'cc-scanner-ghost' : 'cc-scanner-go'}`} onClick={() => gallery.current!.click()}><i className="bi bi-images" aria-hidden /> {touch ? 'Choose from gallery' : `Choose a photo of the ${target}`}</button>
            <p className="cc-scanner-small cc-desktop">or drop a photo here</p>
          </div>
        )}
      </div>

      {aiming ? (
        <div className="cc-scanner-bottom">
          <div className="cc-scanner-slot">
            {aiming === 'back' && photos.front ? <button type="button" className="cc-scanner-done" onClick={() => setAiming(null)} aria-label="Front done. Show the photos"><Preview photo={photos.front} /><span>Front done</span></button>
              : photos.front ? <button type="button" className="cc-scanner-round" onClick={() => setAiming(null)} aria-label="Back to the photos"><i className="bi bi-x-lg" aria-hidden /></button> : null}
          </div>
          <div className="cc-scanner-shutter">
            {shutter && <><button type="button" className="cc-shutter" onClick={() => void shoot()} disabled={!camera.ready} aria-label="Take photo"><span /></button><span>Tap to take photo</span></>}
          </div>
          <div className="cc-scanner-slot">
            {shutter && <button type="button" className="cc-scanner-gallery" onClick={() => gallery.current!.click()} aria-label="Choose from gallery"><i className="bi bi-images" aria-hidden /><span>Gallery</span></button>}
          </div>
        </div>
      ) : (
        <section className="cc-scanner-sheet" aria-label="Photos taken">
          <h2>{both ? 'Front and back captured' : 'Front captured'}</h2>
          <p>{both ? 'Ready to save. Tap × to take a photo again.' : 'Back side has details too? Tap the + box. If not, just save.'}</p>
          <div className="cc-scanner-thumbs">
            {(['front', 'back'] as const).map((side) => {
              const photo = photos[side];
              if (photo) {
                return (
                  <figure key={side}>
                    <div className="cc-scanner-thumb"><Preview photo={photo} />
                      <button type="button" className="cc-scanner-x" aria-label={`Remove the ${side} photo`} onClick={() => remove(side)} disabled={saving}><i className="bi bi-x" aria-hidden /></button>
                    </div>
                    <figcaption>{SIDE_LABEL[side]}{advice[side] && <small className="cc-scanner-advice"><i className="bi bi-exclamation-triangle" aria-hidden /> {advice[side]}</small>}</figcaption>
                  </figure>
                );
              }
              return side === 'back' && (
                <figure key={side}>
                  <button type="button" className="cc-scanner-thumb cc-scanner-add" onClick={addBack} disabled={saving} aria-label="Add the back of the card"><i className="bi bi-plus-lg" aria-hidden /></button>
                  <figcaption className="cc-scanner-optional">Back (optional)</figcaption>
                </figure>
              );
            })}
          </div>
          <Action run={save} icon="bi-check-lg" className="lh-btn-lg cc-scanner-save" disabled={!photos.front || saving}>{saving ? 'Saving…' : 'Save card'}</Action>
        </section>
      )}

      {showWaiting && <Modal title={`Waiting to upload (${waiting.length})`} onClose={() => setShowWaiting(false)}><Waiting userId={user.id} /></Modal>}
    </div>
  );
}

function Preview({ photo }: { photo: Photo }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(photo.blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [photo]);
  return url ? <img src={url} alt="" /> : null;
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
  if (!captures.length) return <p className="cc-muted">Everything has been uploaded.</p>;
  return (
    <>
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
    </>
  );
}
