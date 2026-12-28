// Draws the marks Hover was asked to show. Text from the model is only ever set as text.
import { layoutMark, type Mark } from '../shared/marks';

declare global {
  interface Window { hoverMarks: { onMarks(cb: (marks: Mark[], closable: boolean, pulse: { x: number; y: number } | null, cursor: { x: number; y: number } | null) => void): void; interactive(on: boolean): void; remove(index: number): void } }
}

const SVG = 'http://www.w3.org/2000/svg';
const shapes = document.getElementById('shapes')!;
const notes = document.getElementById('notes')!;

function el(name: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** Each shape is drawn twice, a white line under the coloured one, so it shows on any background. */
function draw(name: string, attrs: Record<string, string | number>, color: string): void {
  shapes.append(el(name, { ...attrs, class: 'halo' }), el(name, { ...attrs, class: `mark c-${color}` }));
}

const pointer = document.getElementById('pointer')!;
let pointerShown = false;

/** Hover's own pointer glides to where it acts; it is only moved here, never redrawn, so the glide is not cut short. */
function movePointer(cursor: { x: number; y: number } | null): void {
  if (!cursor) {
    pointer.classList.remove('on');
    pointerShown = false;
    document.body.dataset.pointer = '';
    return;
  }
  // The first time it appears where it is needed; after that it travels.
  pointer.classList.toggle('glide', pointerShown);
  pointer.style.transform = `translate(${cursor.x}px, ${cursor.y}px)`;
  pointer.classList.add('on');
  pointerShown = true;
  document.body.dataset.pointer = `${cursor.x},${cursor.y}`;
}

function render(marks: Mark[], closable: boolean, pulse: { x: number; y: number } | null, cursor: { x: number; y: number } | null): void {
  movePointer(cursor);
  window.hoverMarks.interactive(false);
  shapes.replaceChildren();
  notes.replaceChildren();
  const area = { width: window.innerWidth, height: window.innerHeight };
  marks.forEach((mark, index) => {
    const at = layoutMark(mark, area);
    if (mark.shape === 'arrow' && at.tail) {
      const angle = Math.atan2(mark.y - at.tail.y, mark.x - at.tail.x);
      const head = (turn: number): string => `${mark.x - 16 * Math.cos(angle + turn)},${mark.y - 16 * Math.sin(angle + turn)}`;
      draw('path', { d: `M${at.tail.x},${at.tail.y} L${mark.x},${mark.y} M${head(0.5)} L${mark.x},${mark.y} L${head(-0.5)}` }, mark.color);
    } else if (mark.shape === 'circle') {
      draw('circle', { cx: mark.x, cy: mark.y, r: mark.size }, mark.color);
    } else if (mark.shape === 'box') {
      draw('rect', { x: mark.x - mark.size, y: mark.y - mark.size, width: mark.size * 2, height: mark.size * 2, rx: 6 }, mark.color);
    }
    if (mark.text && at.note) {
      const note = document.createElement('div');
      note.className = `note c-${mark.color}`;
      note.textContent = mark.text;
      note.style.left = `${at.note.x}px`;
      note.style.top = `${at.note.y}px`;
      notes.append(note);
    }
    // A small X at the mark's upper-left corner removes that mark. The window lets clicks through
    // everywhere else, so it takes the pointer only while it is over the X.
    if (closable) {
      const close = document.createElement('button');
      close.className = 'close';
      close.textContent = '\u00d7';
      close.setAttribute('aria-label', 'Remove this mark');
      const corner = mark.shape === 'arrow' && at.tail ? at.tail : { x: at.shape.x, y: at.shape.y };
      close.style.left = `${Math.max(0, Math.min(corner.x - 9, area.width - 18))}px`;
      close.style.top = `${Math.max(0, Math.min(corner.y - 9, area.height - 18))}px`;
      close.addEventListener('mouseenter', () => window.hoverMarks.interactive(true));
      close.addEventListener('mouseleave', () => window.hoverMarks.interactive(false));
      close.addEventListener('click', () => window.hoverMarks.remove(index));
      notes.append(close);
    }
  });
  // Where Hover has just clicked.
  if (pulse) shapes.append(el('circle', { cx: pulse.x, cy: pulse.y, r: 18, class: 'pulse' }));
  document.body.dataset.marks = String(marks.length);
  document.body.dataset.pulse = pulse ? `${pulse.x},${pulse.y}` : '';
}

window.hoverMarks.onMarks(render);
