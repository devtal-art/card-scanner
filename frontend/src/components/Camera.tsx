import { useCallback, useEffect, useRef, useState } from 'react';
import { checkPhoto, frameToJpeg } from '../photo';
import type { Side } from '../types';

/** Browsers only allow live camera access on HTTPS and on localhost. */
export const liveCamera = () => window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia);

const explain = (error: unknown) => {
  const name = (error as DOMException)?.name;
  if (name === 'NotAllowedError') return 'Camera access is blocked. Allow the camera for this site in your browser settings, or upload a photo instead.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device. Upload a photo instead.';
  if (name === 'NotReadableError') return 'The camera is being used by another app. Close it and try again, or upload a photo.';
  return 'The camera could not be started. Upload a photo instead.';
};

/** The live camera shown in a video element: start, torch, switching cameras and taking a still. */
export function useLiveCamera(enabled = true) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState('');
  const [cameras, setCameras] = useState<string[]>([]);
  const [camera, setCamera] = useState<string>();
  const [torch, setTorch] = useState<boolean | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setReady(false);
    setProblem('');
    void (async () => {
      try {
        const media = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { width: { ideal: 2560 }, height: { ideal: 1440 }, ...(camera ? { deviceId: { exact: camera } } : { facingMode: { ideal: 'environment' } }) },
        });
        if (cancelled) { media.getTracks().forEach((t) => t.stop()); return; }
        stream.current = media;
        const track = media.getVideoTracks()[0]!;
        const abilities = track.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
        setTorch(abilities?.torch ? false : null);
        video.current!.srcObject = media;
        await video.current!.play().catch(() => {}); // interrupted when the dialog closes straight away
        setCameras((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').map((d) => d.deviceId));
      } catch (error) {
        if (!cancelled) setProblem(explain(error));
      }
    })();
    return () => {
      cancelled = true;
      stream.current?.getTracks().forEach((t) => t.stop());
      stream.current = null;
    };
  }, [camera, enabled]);

  /** The whole frame is kept. The guide only helps with aim, so a card slightly outside it is not cut off. */
  const still = useCallback(async () => {
    const source = video.current!;
    const canvas = document.createElement('canvas');
    canvas.width = source.videoWidth;
    canvas.height = source.videoHeight;
    canvas.getContext('2d')!.drawImage(source, 0, 0);
    return frameToJpeg(canvas);
  }, []);
  const toggleTorch = async () => {
    await stream.current?.getVideoTracks()[0]?.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] }).then(() => setTorch(!torch), () => setTorch(null));
  };
  const switchCamera = cameras.length > 1
    ? () => setCamera(cameras[(cameras.indexOf(camera ?? stream.current?.getVideoTracks()[0]?.getSettings().deviceId ?? '') + 1) % cameras.length])
    : null;
  const onLoadedData = () => setReady(true);
  return { video, ready, problem, torch, toggleTorch, switchCamera, still, onLoadedData };
}

/** Full-screen camera window, used to retake one photo from the review page. */
export function Camera({ side, sides, onPhoto, onClose }: { side: Side; sides: Side[]; onPhoto: (side: Side, photo: Blob) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { video, ready, problem, torch, toggleTorch, switchCamera, still, onLoadedData } = useLiveCamera();
  const [current, setCurrent] = useState(side);
  const [taken, setTaken] = useState<{ blob: Blob; url: string; advice: string[] } | null>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => () => { if (taken) URL.revokeObjectURL(taken.url); }, [taken]);

  const capture = async () => {
    const blob = await still();
    setTaken({ blob, url: URL.createObjectURL(blob), advice: await checkPhoto(blob) });
  };

  const use = () => {
    onPhoto(current, taken!.blob);
    setTaken(null);
    const next = sides[sides.indexOf(current) + 1];
    if (next && current === side) setCurrent(next);
    else onClose();
  };
  const heading = sides.length > 1 ? `${current === 'front' ? 'Front' : 'Back'} of the card` : 'Business card';

  return (
    <dialog ref={dialog} className="cc-camera" aria-label={`Camera: ${heading}`} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header>
        <strong>{heading}</strong>
        <button type="button" onClick={onClose} aria-label="Close camera"><i className="bi bi-x-lg" aria-hidden /></button>
      </header>
      <div className="cc-camera-view">
        <video ref={video} playsInline muted onLoadedData={onLoadedData} hidden={Boolean(taken || problem)} />
        {taken && <img src={taken.url} alt="The photo you just took" />}
        {!taken && !problem && <div className="cc-guide" aria-hidden><i /><i /><i /><i /></div>}
        {problem && <p className="cc-camera-problem" role="alert"><i className="bi bi-camera-video-off" aria-hidden /> {problem}</p>}
        {!problem && <p className={`cc-camera-tip ${taken?.advice.length ? 'is-warning' : ''}`} role="status">{taken ? taken.advice[0] ?? 'Looks good' : 'Fit the card inside the frame and hold still'}</p>}
      </div>
      <footer>
        {problem ? <button type="button" className="lh-btn lh-btn-primary" onClick={onClose}>Back</button>
          : taken ? (
            <>
              <button type="button" className="lh-btn lh-btn-secondary lh-btn-lg" onClick={() => setTaken(null)}><i className="bi bi-arrow-counterclockwise" aria-hidden /> Retake</button>
              <button type="button" className="lh-btn lh-btn-primary lh-btn-lg" onClick={use}><i className="bi bi-check-lg" aria-hidden /> Use photo</button>
            </>
          ) : (
            <>
              <button type="button" className="cc-camera-side" onClick={toggleTorch} aria-pressed={torch ?? undefined} aria-label="Torch" style={{ visibility: torch === null ? 'hidden' : 'visible' }}><i className={`bi ${torch ? 'bi-lightning-charge-fill' : 'bi-lightning-charge'}`} aria-hidden /></button>
              <button type="button" className="cc-shutter" onClick={capture} disabled={!ready} aria-label="Take photo"><span /></button>
              <button type="button" className="cc-camera-side" aria-label="Switch camera" style={{ visibility: switchCamera ? 'visible' : 'hidden' }} onClick={() => switchCamera?.()}><i className="bi bi-arrow-repeat" aria-hidden /></button>
            </>
          )}
      </footer>
    </dialog>
  );
}
