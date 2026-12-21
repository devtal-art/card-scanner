import { useEffect, useRef, useState } from 'react';
import { messageOf } from '../api';
import type { Photo } from '../offline';
import { checkPhoto, prepareFile } from '../photo';
import type { Side } from '../types';
import { useToast } from '../ui';
import { liveCamera } from './Camera';

/** One side of the card: choose camera or upload, then preview, retake, replace or remove. */
export function PhotoSlot({ title, side, photo, onPhoto, onCamera, onRemove }: {
  title: string; side: Side; photo?: Photo; onPhoto: (photo: Photo) => void; onCamera: () => void; onRemove: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const phone = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [url, setUrl] = useState('');
  const [advice, setAdvice] = useState<string[]>([]);
  const toast = useToast();

  useEffect(() => {
    if (!photo) { setUrl(''); setAdvice([]); return; }
    const next = URL.createObjectURL(photo.blob);
    let current = true;
    setUrl(next);
    checkPhoto(photo.blob).then((a) => current && setAdvice(a), () => {});
    return () => { current = false; URL.revokeObjectURL(next); };
  }, [photo]);

  const accept = async (file: File | undefined, source: Photo['source']) => {
    if (!file) return;
    try {
      onPhoto({ blob: await prepareFile(file), source });
    } catch (error) {
      toast(messageOf(error), 'danger');
    }
  };
  const input = (ref: typeof picker, source: Photo['source'], extra = {}) => (
    <input ref={ref} type="file" accept="image/*" hidden data-testid={`${source}-${side}`} {...extra} onChange={(e) => { void accept(e.target.files?.[0], source); e.target.value = ''; }} />
  );
  // Without HTTPS the live view is not allowed, so phones open their own camera app instead.
  const openCamera = () => (liveCamera() ? onCamera() : phone.current!.click());

  return (
    <section className="cc-slot" aria-label={title}>
      <h2 className="cc-slot-title">{title}{photo && <span className="lh-badge lh-badge-success"><i className="bi bi-check-lg" aria-hidden /> Added</span>}</h2>
      {input(picker, 'upload')}{input(phone, 'camera', { capture: 'environment' })}
      {photo ? (
        <>
          <div className="cc-slot-preview">{url && <img src={url} alt={`${title} preview`} />}</div>
          {advice.map((a) => <p key={a} className="cc-field-check"><i className="bi bi-exclamation-triangle" aria-hidden /> {a}</p>)}
          <div className="cc-slot-actions">
            <button type="button" className="lh-btn lh-btn-secondary lh-btn-sm" onClick={openCamera}><i className="bi bi-camera" aria-hidden /> Retake</button>
            <button type="button" className="lh-btn lh-btn-secondary lh-btn-sm" onClick={() => picker.current!.click()}><i className="bi bi-upload" aria-hidden /> Replace</button>
            <button type="button" className="lh-btn lh-btn-secondary lh-btn-sm" onClick={onRemove}><i className="bi bi-trash3" aria-hidden /> Remove</button>
          </div>
        </>
      ) : (
        <div className={`lh-dropzone cc-drop ${dragging ? 'dragover' : ''}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); void accept(e.dataTransfer.files[0], 'upload'); }}>
          <button type="button" className="lh-btn lh-btn-primary lh-btn-lg" onClick={openCamera}><i className="bi bi-camera" aria-hidden /> Use camera</button>
          <button type="button" className="lh-btn lh-btn-secondary lh-btn-lg" onClick={() => picker.current!.click()}><i className="bi bi-upload" aria-hidden /> Upload image</button>
          <p className="lh-dropzone-desc cc-desktop">or drop a photo here</p>
        </div>
      )}
    </section>
  );
}
