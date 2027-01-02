import { mode } from '../animations/pose';
export function init(doc: Document, loadScene = () => import('../scenes/rook')) {
  const win = doc.defaultView!;
  const get = <T extends HTMLElement = HTMLElement>(s: string) => doc.querySelector<T>(s)!;
  for (const group of ['code', 'view']) {
    const buttons = doc.querySelectorAll<HTMLButtonElement>('[data-' + group + ']');
    buttons.forEach((button) => {
      button.parentElement!.hidden = false;
      button.onclick = () => {
        buttons.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
        if (group === 'code') {
          doc.querySelectorAll('pre').forEach((el) => (el.hidden = el.id !== button.dataset.code));
          get('.terminal [role=status]').textContent = '';
        } else {
          const img = get<HTMLImageElement>('figure img');
          img.src = '/studio-' + button.dataset.view + '.png';
          img.alt = button.dataset.alt!;
          get<HTMLAnchorElement>('figure a').href = img.src;
          get('figcaption').textContent =
            button.textContent + ' · Synthetic data · Open image for full size';
        }
      };
    });
  }
  get('pre#server').hidden = true;
  doc.querySelectorAll<HTMLButtonElement>('.copy').forEach((button) => {
    button.hidden = false;
    const sample = button.dataset.target === 'sample';
    const status = get((sample ? '.terminal' : '#start') + ' [role=status]');
    let timeout: number;
    button.onclick = async () => {
      const source = get(sample ? 'pre:not([hidden]) code' : '#command');
      const text = source.textContent!;
      try {
        await win.navigator.clipboard.writeText(text);
        status.textContent = sample ? 'Example copied' : 'Command copied';
      } catch {
        const range = doc.createRange();
        range.selectNodeContents(source);
        win.getSelection()?.removeAllRanges();
        win.getSelection()?.addRange(range);
        status.textContent = sample
          ? 'Select the example and copy manually.'
          : 'Copy manually: ' + text;
      }
      win.clearTimeout(timeout);
      timeout = win.setTimeout(() => (status.textContent = ''), 4000);
    };
  });
  if (!win.matchMedia) return;
  const reduce = win.matchMedia('(prefers-reduced-motion: reduce)');
  const compact = win.matchMedia('(max-width: 800px), (pointer: coarse)');
  const control = get<HTMLButtonElement>('#motion');
  const journey = get('#journey');
  let override: boolean | undefined;
  let near = journey.getBoundingClientRect().bottom > 0;
  let teardown: (() => void) | undefined;
  let loading: AbortController | undefined;
  let failed = false;
  function update() {
    const motion = override ?? !reduce.matches;
    control.setAttribute('aria-pressed', String(motion));
    control.querySelector('span')!.textContent = motion ? 'Motion on' : 'Motion off';
    doc.documentElement.classList.toggle('moving', motion);
    if (mode(motion, compact.matches, near) !== 'scene' || failed) {
      loading?.abort();
      loading = undefined;
      teardown?.();
      teardown = undefined;
      return;
    }
    if (loading) return;
    loading = new AbortController();
    const { signal } = loading;
    void loadScene()
      .then(async ({ mount }) => {
        if (signal.aborted) return;
        const stop = await mount(journey, signal, () => {
          failed = true;
          update();
        });
        if (signal.aborted) stop();
        else teardown = stop;
      })
      .catch(() => {
        if (!signal.aborted) {
          failed = true;
          update();
        }
      });
  }
  control.hidden = false;
  control.onclick = () => {
    override = control.getAttribute('aria-pressed') !== 'true';
    update();
  };
  reduce.addEventListener('change', update);
  compact.addEventListener('change', update);
  if (win.IntersectionObserver) {
    const observer = new win.IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === journey) {
          near = entry.isIntersecting;
          update();
        } else if (entry.isIntersecting) {
          entry.target.classList.add('seen');
          observer.unobserve(entry.target);
        }
      }
    });
    observer.observe(journey);
    for (const id of ['#architecture', '#studio', '#hosting']) observer.observe(get(id));
  }
  update();
}
