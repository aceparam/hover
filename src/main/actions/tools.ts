// Provider-neutral tool definitions. The same JSON-schema tools are handed to
// Claude, GPT and Gemini, so acting works the same whichever model is selected.

export interface ToolDef {
  name: string;
  description: string;
  parameters: { type: 'object'; properties: Record<string, Record<string, unknown>>; required: string[]; additionalProperties: false };
  /** 'screen' tools need screen access; 'action' tools need actions enabled and approval. */
  group: 'screen' | 'action' | 'control';
  /** Tools that take x/y need a screenshot to aim with, so they also need screen access. */
  needsCoordinates?: boolean;
  /** Offered only where Hover can read the controls of the front window (Windows). */
  needsElements?: boolean;
  /** A screen tool that is only useful for acting, so it is offered only when actions are on. */
  needsActions?: boolean;
}

const xy = {
  x: { type: 'integer', description: 'X in pixels on the most recent screenshot (origin top-left).' },
  y: { type: 'integer', description: 'Y in pixels on the most recent screenshot (origin top-left).' },
};

function obj(properties: ToolDef['parameters']['properties'], required: string[]): ToolDef['parameters'] {
  return { type: 'object', properties, required, additionalProperties: false };
}

export const TOOLS: ToolDef[] = [
  {
    name: 'take_screenshot',
    group: 'screen',
    description:
      "Capture the user's screen as it is right now. Call this after acting to check the result before the next step. With more than one display you get the one the user is working on; pass display to look at another. Clicks always refer to the most recent screenshot.",
    parameters: obj({ display: { type: 'integer', description: 'Optional. Which display to capture when there are several: 1 is the leftmost.' } }, []),
  },
  {
    name: 'wait_for_change',
    group: 'screen',
    description:
      'Wait until the screen looks different from the most recent screenshot, then get a screenshot of it. Hover watches the screen itself, so this is the fast way to wait for something to happen (a page to load, the other side to move, a download to finish). Returns at once if it has already changed. If what came is not what you were waiting for, call it again.',
    parameters: obj({ seconds: { type: 'number', description: 'Longest time to wait, 1 to 60. Default 20.' } }, []),
  },
  {
    name: 'zoom',
    group: 'screen',
    needsCoordinates: true,
    needsActions: true,
    description:
      'Look closer at a point on the most recent screenshot: you get an enlarged picture of the area around it. Use it before clicking something small or in a crowded area (an icon, a checkbox, a close button, a row in a dense list). The enlarged picture then counts as the most recent screenshot, so take the position for your click from it.',
    parameters: obj({ ...xy }, ['x', 'y']),
  },
  {
    name: 'point_out',
    group: 'screen',
    needsCoordinates: true,
    description:
      'Draw a mark on the user\'s screen at a point on the most recent screenshot, to show them where something is: an arrow to it, a circle or box around it, or a note alone, with an optional short note beside it. Nothing is clicked or changed. Use it when the user asks where something is or how to do something themselves, and to label what you are explaining. Call it once per thing to show; the marks stay until the next request or until you call clear_marks.',
    parameters: obj(
      {
        ...xy,
        shape: { type: 'string', enum: ['arrow', 'circle', 'box', 'note'], description: 'Default arrow. Use circle or box to go around a control or an area, and note to put text alone at that point.' },
        color: { type: 'string', enum: ['red', 'yellow', 'green', 'blue', 'white', 'black'], description: 'Default red. Use another when the user asks for one or red would not show.' },
        size: { type: 'integer', description: 'For circle and box: half its width in screenshot pixels, so that it goes around the thing. Default 28.' },
        text: { type: 'string', description: 'Optional note shown beside the mark, a few words (for example "Click here first"). At most 140 characters.' },
      },
      ['x', 'y'],
    ),
  },
  {
    name: 'clear_marks',
    group: 'screen',
    description: 'Remove every mark drawn with point_out from the screen.',
    parameters: obj({}, []),
  },
  {
    name: 'click',
    group: 'action',
    needsCoordinates: true,
    description:
      'Click at a point on the most recent screenshot. Aim at the middle of the control. Clicking a window also brings it to the front, and clicking inside a text field puts the caret there. Pass target with the name of what you mean to click.',
    parameters: obj(
      {
        ...xy,
        target: {
          type: 'string',
          description: 'The name of the control you mean to click, as shown on screen or in the item list (e.g. "Eight", "Sign in", "Close"). Leave it out only for empty space or something with no name.',
        },
        button: { type: 'string', enum: ['left', 'right'], description: 'Mouse button. Default left.' },
        count: { type: 'integer', enum: [1, 2], description: '2 for a double-click. Default 1.' },
      },
      ['x', 'y'],
    ),
  },
  {
    name: 'drag',
    group: 'action',
    needsCoordinates: true,
    description:
      'Press the left mouse button at one point on the most recent screenshot, move to another point and release: for moving a piece on a board, a slider, a file, a window, or selecting a range. Use click instead when a plain click does the job.',
    parameters: obj(
      {
        x: { type: 'integer', description: 'X of the start point, in pixels on the most recent screenshot.' },
        y: { type: 'integer', description: 'Y of the start point.' },
        to_x: { type: 'integer', description: 'X of the end point, in pixels on the most recent screenshot.' },
        to_y: { type: 'integer', description: 'Y of the end point.' },
      },
      ['x', 'y', 'to_x', 'to_y'],
    ),
  },
  {
    name: 'click_element',
    group: 'action',
    needsCoordinates: true,
    needsElements: true,
    description:
      'Click one of the numbered items listed with the most recent screenshot. Hover clicks the exact middle of it, so prefer this to click whenever the thing you want is in the list.',
    parameters: obj(
      {
        id: { type: 'integer', description: 'The number of the item in the list that came with the most recent screenshot.' },
        button: { type: 'string', enum: ['left', 'right'], description: 'Mouse button. Default left.' },
        count: { type: 'integer', enum: [1, 2], description: '2 for a double-click. Default 1.' },
      },
      ['id'],
    ),
  },
  {
    name: 'scroll',
    group: 'action',
    needsCoordinates: true,
    description: 'Scroll at a point on the most recent screenshot.',
    parameters: obj(
      {
        ...xy,
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'integer', description: 'Scroll steps, 1-20. Default 5.' },
      },
      ['x', 'y', 'direction'],
    ),
  },
  {
    name: 'type_text',
    group: 'action',
    description:
      'Type text into whatever currently has keyboard focus. The right window must be in front and the caret must be in the right field: click inside the field first unless you can see it is already there. The result names the window that received the text.',
    parameters: obj({ text: { type: 'string' } }, ['text']),
  },
  {
    name: 'press_keys',
    group: 'action',
    description:
      'Press a key or key combination, e.g. "enter", "escape", "tab", "cmd+c", "ctrl+shift+t", "alt+left". Modifiers: cmd, ctrl, alt, shift. Use cmd on macOS and ctrl on Windows/Linux for shortcuts.',
    parameters: obj({ keys: { type: 'string' } }, ['keys']),
  },
  {
    name: 'open_url',
    group: 'action',
    description: "Open an http(s) URL in the user's default browser.",
    parameters: obj({ url: { type: 'string' } }, ['url']),
  },
  {
    name: 'open_app',
    group: 'action',
    description: 'Open or bring to the front an installed application by name, e.g. "Notes" or "Safari".',
    parameters: obj({ name: { type: 'string' } }, ['name']),
  },
  {
    name: 'wait',
    group: 'action',
    description: 'Wait for the UI to settle, e.g. after opening an app or loading a page.',
    parameters: obj({ seconds: { type: 'number', description: '0.2 to 5.' } }, ['seconds']),
  },
];

/** Offered only to the quick model: passes the request to the user's main model. Hover handles it itself. */
export const HAND_OVER: ToolDef = {
  name: 'hand_over',
  group: 'control',
  description: 'Pass this request to the stronger, slower model. It continues with everything you have seen so far. Call it alone, before acting, when the request needs more than a quick answer or one or two obvious steps.',
  parameters: obj({}, []),
};

/** Offered only for a request that was heard through the microphone: the model's way to say the words were not meant for Hover. */
export const NOT_FOR_ME: ToolDef = {
  name: 'not_for_me',
  group: 'control',
  description: 'Call this alone, writing nothing, when what was heard is not addressed to you: people talking to each other or on a call, someone thinking aloud, audio from a video, a fragment, or noise. Hover then drops it silently.',
  parameters: obj({}, []),
};

export function availableTools(opts: { screen: boolean; actions: boolean; elements?: boolean }): ToolDef[] {
  return TOOLS.filter((t) => {
    if (t.group === 'control') return false;
    if (t.group === 'screen') return opts.screen && (!t.needsActions || opts.actions);
    if (!opts.actions) return false;
    if (t.needsElements && !opts.elements) return false;
    return !t.needsCoordinates || opts.screen;
  });
}

export type ToolInput = Record<string, unknown>;

/**
 * Validates model-supplied input against a tool's schema. Model output is
 * untrusted and streamed tool input is not validated server-side, so nothing
 * runs until this passes. Returns an error string, or null when valid.
 */
export function validateInput(tool: ToolDef, input: unknown): string | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return 'input must be an object';
  const rec = input as ToolInput;
  for (const key of tool.parameters.required) {
    if (rec[key] === undefined || rec[key] === null) return `missing required field "${key}"`;
  }
  for (const [key, value] of Object.entries(rec)) {
    const spec = tool.parameters.properties[key];
    if (!spec) return `unknown field "${key}"`;
    if (value === undefined || value === null) continue;
    if (spec.type === 'integer' && !(typeof value === 'number' && Number.isInteger(value))) return `"${key}" must be an integer`;
    if (spec.type === 'number' && !(typeof value === 'number' && Number.isFinite(value))) return `"${key}" must be a number`;
    if (spec.type === 'string' && typeof value !== 'string') return `"${key}" must be a string`;
    if (Array.isArray(spec.enum) && !spec.enum.includes(value)) return `"${key}" must be one of ${spec.enum.join(', ')}`;
  }
  return null;
}

/** One-line, human-readable description of a call, shown in the approval card. */
export function summarize(name: string, input: ToolInput): string {
  const clip = (s: unknown, n = 80) => {
    const str = String(s ?? '');
    return str.length > n ? `${str.slice(0, n)}…` : str;
  };
  switch (name) {
    case 'take_screenshot':
      return typeof input.display === 'number' ? `Look at display ${input.display}` : 'Look at the screen';
    case 'zoom':
      return `Look closer at (${input.x}, ${input.y})`;
    case 'point_out':
      return input.text ? `Point out “${clip(input.text)}”` : `Point at (${input.x}, ${input.y})`;
    case 'clear_marks':
      return 'Clear the marks';
    case 'click': {
      // The name is the model's own statement of what it is aiming for, not something Hover has confirmed: worded to say so.
      const target = typeof input.target === 'string' && input.target.trim() ? `, aiming for “${clip(input.target.trim(), 40)}”` : '';
      return `${input.count === 2 ? 'Double-click' : input.button === 'right' ? 'Right-click' : 'Click'} at (${input.x}, ${input.y})${target}`;
    }
    case 'drag':
      return `Drag from (${input.x}, ${input.y}) to (${input.to_x}, ${input.to_y})`;
    case 'wait_for_change':
      return 'Wait for the screen to change';
    case 'click_element':
      return `${input.count === 2 ? 'Double-click' : input.button === 'right' ? 'Right-click' : 'Click'} item ${input.id}`;
    case 'scroll':
      return `Scroll ${input.direction} at (${input.x}, ${input.y})`;
    case 'type_text':
      return `Type “${clip(input.text)}”`;
    case 'press_keys':
      return `Press ${clip(input.keys, 40)}`;
    case 'open_url':
      return `Open ${clip(input.url, 100)}`;
    case 'open_app':
      return `Open app “${clip(input.name, 40)}”`;
    case 'wait':
      return `Wait ${input.seconds}s`;
    default:
      return name;
  }
}

/**
 * The same tools described for models that point on a fixed grid (0 to `grid`
 * on both axes) rather than in screenshot pixels.
 */
export function withGrid(tools: ToolDef[], grid: number, surface = 'the most recent screenshot'): ToolDef[] {
  return tools.map((tool) => {
    if (!tool.needsCoordinates) return tool;
    const properties = { ...tool.parameters.properties };
    for (const key of ['x', 'y', 'to_x', 'to_y'] as const) {
      const axis = key.endsWith('x') ? 'x' : 'y';
      if (properties[key]) {
        properties[key] = {
          ...properties[key],
          description: `${axis === 'x' ? `Horizontal position on ${surface}: 0 is its left edge, ${grid} its right edge` : `Vertical position on ${surface}: 0 is its top edge, ${grid} its bottom edge`}. Not pixels.`,
        };
      }
    }
    return { ...tool, description: tool.description.replace('on the most recent screenshot', `on ${surface}`), parameters: { ...tool.parameters, properties } };
  });
}
