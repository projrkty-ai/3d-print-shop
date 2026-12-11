import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';

export function TrueScaleAR({ url }: { url: string }) {
  const host = useRef<HTMLDivElement>(null);
  const stop = useRef<(() => void) | null>(null);
  const generation = useRef(0);
  const [supported, setSupported] = useState(false);
  const [error, setError] = useState('');
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    let current = true;
    if (navigator.xr) void navigator.xr.isSessionSupported('immersive-ar')
      .then((value) => { if (current) setSupported(value); })
      .catch((reason: unknown) => { console.warn('AR capability check failed', reason); if (current) setError(t('AR is unavailable. Use the dimensioned preview.')); });
    return () => { current = false; generation.current++; stop.current?.(); };
  }, []);
  useEffect(() => { generation.current++; stop.current?.(); stop.current = null; setStarting(false); setActive(false); }, [url]);

  async function start() {
    if (starting || active) return;
    const attempt = ++generation.current;
    setStarting(true);
    setError('');
    let close: (() => void) | null = null;
    try {
      if (!navigator.xr || !host.current) return;
      const session = await navigator.xr.requestSession('immersive-ar', { requiredFeatures: ['hit-test'], optionalFeatures: ['local-floor'] });
      close = () => { void session.end().catch((reason: unknown) => console.warn('Could not end AR session', reason)); };
      if (attempt !== generation.current) { close(); return; }
      stop.current = close;
      const THREE = await import('three');
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      if (attempt !== generation.current || !host.current) { close(); return; }
      const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
      renderer.xr.enabled = true;
      renderer.setSize(window.innerWidth, window.innerHeight);
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera();
      scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 3));
      let placed = false;
      let object: import('three').Object3D | null = null;
      let cleaned = false;
      const disposeModel = () => object?.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose();
          const materials = Array.isArray(child.material) ? child.material : [child.material];
          materials.forEach((material: import('three').Material) => material.dispose());
        }
      });
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        renderer.setAnimationLoop(null);
        disposeModel();
        renderer.dispose(); renderer.domElement.remove();
        if (attempt === generation.current) { setActive(false); stop.current = null; }
      };
      const endSession = close;
      close = () => { endSession(); cleanup(); };
      stop.current = close;
      session.addEventListener('end', cleanup, { once: true });
      host.current.append(renderer.domElement);
      await renderer.xr.setSession(session);
      const model = await new GLTFLoader().loadAsync(url);
      object = model.scene;
      if (attempt !== generation.current || cleaned) { disposeModel(); cleanup(); return; }
      object.visible = false; scene.add(object);
      const viewer = await session.requestReferenceSpace('viewer');
      const hitTest = await session.requestHitTestSource?.({ space: viewer });
      if (attempt !== generation.current || cleaned) { close(); return; }
      if (!hitTest) throw new Error(t('Surface placement is unavailable on this device.'));
      session.addEventListener('select', () => { if (object?.visible) placed = !placed; });
      renderer.setAnimationLoop((_time, frame) => {
        const reference = renderer.xr.getReferenceSpace();
        if (!placed && frame && reference && object) {
          const hit = frame.getHitTestResults(hitTest)[0];
          const pose = hit?.getPose(reference);
          object.visible = !!pose;
          if (pose) { object.matrix.fromArray(pose.transform.matrix); object.matrix.decompose(object.position, object.quaternion, object.scale); }
        }
        renderer.render(scene, camera);
      });
      setActive(true);
    } catch (reason) {
      close?.();
      console.warn('AR placement failed', reason);
      if (attempt === generation.current) setError(reason instanceof Error ? reason.message : t('AR is unavailable. Use the dimensioned preview.'));
    } finally {
      if (attempt === generation.current) setStarting(false);
    }
  }
  return <section>
    <p>{t('AR uses real-world meters. Lettering, textures and filament colors are omitted; nothing private is published.')}</p>
    {supported ? <button type="button" className="btn btn--ghost" disabled={starting} onClick={() => active ? stop.current?.() : void start()}>
      {active ? t('Close AR') : t('Place at true scale in AR')}
    </button> : <p className="muted">{t('AR is unavailable. Use the dimensioned preview.')}</p>}
    {active && <p>{t('Point at a surface. Tap to place; tap again to move.')}</p>}
    {error && <p role="alert">{error}</p>}
    <div ref={host} />
  </section>;
}
