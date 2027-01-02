import {
  ACESFilmicToneMapping,
  AmbientLight,
  DirectionalLight,
  Mesh,
  OrthographicCamera,
  Scene,
  WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { PMREMGenerator, type WebGLRenderTarget } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { pose } from '../animations/pose';

const names = ['Base', 'Core', 'SessionBand', 'FactorRing', 'IdentityRing', 'Shell', 'Crown'];
export async function mount(journey: HTMLElement, signal: AbortSignal, fail: () => void) {
  const canvas = journey.querySelector('canvas')!;
  const shade = journey.querySelector<HTMLElement>('.shade')!;
  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 50);
  camera.position.set(2.8, 2.65, 10);
  camera.lookAt(0, 0, 0);
  if (!canvas.getContext('webgl2', { alpha: true, antialias: true }))
    throw Error('WebGL unavailable');
  const response = await fetch('/rook.glb', { signal });
  if (!response.ok) throw Error('Model unavailable');
  const model = (await new GLTFLoader().parseAsync(await response.arrayBuffer(), '/')).scene;
  scene.add(model);
  let renderer: WebGLRenderer | undefined;
  let reflections: WebGLRenderTarget | undefined;
  let trigger: ScrollTrigger | undefined;
  let frame = 0;
  const events = new AbortController();
  const options = { signal: events.signal };
  const state = { entry: window.scrollY > 0 ? 1 : 0, x: 0, y: 0 };
  function stop() {
    cancelAnimationFrame(frame);
    events.abort();
    trigger?.kill();
    gsap.killTweensOf(state);
    if (renderer) {
      journey.classList.remove('live');
      delete journey.dataset.layer;
      shade.style.removeProperty('opacity');
      reflections?.dispose();
      renderer.dispose();
    }
    scene.traverse((o) => {
      if (o instanceof Mesh) {
        o.geometry.dispose();
        o.material.dispose();
      }
    });
  }
  try {
    if (signal.aborted) return stop;
    const parts = names.map((name) => {
      const part = model.getObjectByName(name);
      if (!part || !Number.isFinite(part.userData.lift)) throw Error('Incomplete model');
      return part;
    });
    const gl = (renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true }));
    gl.toneMapping = ACESFilmicToneMapping;
    const generator = new PMREMGenerator(gl);
    const room = new RoomEnvironment();
    reflections = generator.fromScene(room, 0.04);
    scene.environment = reflections.texture;
    scene.environmentIntensity = 0.75;
    room.dispose();
    generator.dispose();
    scene.add(new AmbientLight(0xbfdcff, 1.15));
    function light(color: number, power: number, x: number, y: number, z: number) {
      const source = new DirectionalLight(color, power);
      source.position.set(x, y, z);
      scene.add(source);
      return source;
    }
    const rim = light(0x9edcff, 9, -4, 3, -3);
    light(0xd1ebff, 5, 3, 1, -1);
    light(0xe6f2ff, 4, -2, 5, 4);
    let ratio = Math.min(window.devicePixelRatio, 1.5);
    function resize() {
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      const aspect = w / Math.max(h, 1);
      const size = Math.max(4.5, 3.1 / aspect);
      camera.top = size / 2;
      camera.bottom = -size / 2;
      camera.right = (size * aspect) / 2;
      camera.left = -camera.right;
      camera.updateProjectionMatrix();
      gl.setPixelRatio(ratio);
      gl.setSize(w, h, false);
    }
    resize();
    window.addEventListener('resize', resize, options);
    canvas.addEventListener('webglcontextlost', fail, options);
    journey.addEventListener(
      'pointermove',
      (event) => {
        gsap.to(state, {
          x: (event.clientX / innerWidth - 0.5) * 0.07,
          y: (event.clientY / innerHeight - 0.5) * 0.07,
          duration: 0.55,
          overwrite: 'auto',
        });
      },
      options,
    );
    gsap.registerPlugin(ScrollTrigger);
    const scroll = (trigger = ScrollTrigger.create({
      trigger: journey,
      start: 'top top',
      end: 'bottom bottom',
    }));
    gsap.to(state, { entry: 1, duration: 2.5, ease: 'power2.out' });
    let activeLayer = '';
    let previous = 0,
      slow = 0;
    function tick(time: number) {
      const { lift, scale, turn, reveal } = pose(scroll.progress);
      model.scale.setScalar(scale);
      model.rotation.y = turn + state.x * (1 - lift) + Math.sin(time / 7000) * 0.09 * (1 - lift);
      model.rotation.x = state.y * (1 - lift);
      rim.position.x = -4 + state.entry * 6;
      rim.intensity = 9 + 6 * Math.sin(Math.PI * state.entry);
      const layer = lift < 0.32 ? '' : lift < 0.6 ? 'identity' : lift < 0.88 ? 'factor' : 'session';
      if (layer !== activeLayer) {
        activeLayer = layer;
        journey.dataset.layer = layer;
      }
      parts.forEach((part) => (part.position.y = (part.userData.lift - 0.345) * lift));
      parts[3].rotation.y = (time * Math.PI) / 22500 + lift * 1.3;
      parts[4].rotation.y = -state.entry * 0.6 - lift;
      shade.style.opacity = String(1 - reveal * 0.86);
      try {
        gl.render(scene, camera);
      } catch {
        fail();
        return;
      }
      journey.classList.add('live');
      slow = time - previous > 34 ? slow + 1 : Math.max(0, slow - 1);
      previous = time;
      if (slow > 45) {
        if (ratio <= 0.75) {
          fail();
          return;
        }
        ratio = 0.75;
        resize();
        slow = 0;
      }
      frame = requestAnimationFrame(tick);
    }
    document.addEventListener(
      'visibilitychange',
      () => {
        cancelAnimationFrame(frame);
        if (!document.hidden) frame = requestAnimationFrame(tick);
      },
      options,
    );
    frame = requestAnimationFrame(tick);
    return stop;
  } catch (error) {
    stop();
    throw error;
  }
}
