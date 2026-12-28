// Draws the marks Hover was asked to show. Text from the model is only ever set as text.
import { layoutMark, type Mark } from '../shared/marks';

declare global {
  interface Window { hoverMarks: { onMarks(cb: (marks: Mark[]) => void): void } }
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
function draw(name: string, attrs: Record<string, string | number>): void {
  shapes.append(el(name, { ...attrs, class: 'halo' }), el(name, { ...attrs, class: 'mark' }));
}

function render(marks: Mark[]): void {
  shapes.replaceChildren();
  notes.replaceChildren();
  const area = { width: window.innerWidth, height: window.innerHeight };
  for (const mark of marks) {
    const at = layoutMark(mark, area);
    if (mark.shape === 'arrow' && at.tail) {
      const angle = Math.atan2(mark.y - at.tail.y, mark.x - at.tail.x);
      const head = (turn: number): string => `${mark.x - 16 * Math.cos(angle + turn)},${mark.y - 16 * Math.sin(angle + turn)}`;
      draw('path', { d: `M${at.tail.x},${at.tail.y} L${mark.x},${mark.y} M${head(0.5)} L${mark.x},${mark.y} L${head(-0.5)}` });
    } else if (mark.shape === 'circle') {
      draw('circle', { cx: mark.x, cy: mark.y, r: mark.size });
    } else {
      draw('rect', { x: mark.x - mark.size, y: mark.y - mark.size, width: mark.size * 2, height: mark.size * 2, rx: 6 });
    }
    if (mark.text && at.note) {
      const note = document.createElement('div');
      note.className = 'note';
      note.textContent = mark.text;
      note.style.left = `${at.note.x}px`;
      note.style.top = `${at.note.y}px`;
      notes.append(note);
    }
  }
  document.body.dataset.marks = String(marks.length);
}

window.hoverMarks.onMarks(render);
