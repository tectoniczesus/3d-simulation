/** What the player simulation needs from input. The headless test fakes this. */
export interface Controls {
  isDown(code: string): boolean;
  /** true if the key/button went down since the last physics step */
  wasPressed(code: string): boolean;
}

const BLOCK_DEFAULT = new Set(['Space', 'Tab', 'F1', 'Backquote', 'KeyC', 'KeyG', 'KeyF', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight']);

/**
 * Keyboard + mouse. Mouse buttons use the codes "Mouse0" (left) and "Mouse2" (right).
 * Mouse look only works while the pointer is locked (click the game to lock).
 */
export class Input implements Controls {
  private down = new Set<string>();
  private pressed = new Set<string>();
  private mouseDX = 0;
  private mouseDY = 0;
  locked = false;
  /** played with fingers (see ui/Touch.ts): no pointer to lock, and the mouse events phones make up are ignored */
  touch = false;
  onLockChange: (locked: boolean) => void = () => {};

  constructor(private el: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      if (BLOCK_DEFAULT.has(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.press(e.code);
    });
    window.addEventListener('keyup', (e) => this.release(e.code));
    el.addEventListener('mousedown', (e) => {
      if (!this.locked || this.touch) return;
      this.press('Mouse' + e.button);
    });
    window.addEventListener('mouseup', (e) => !this.touch && this.release('Mouse' + e.button));
    window.addEventListener('mousemove', (e) => {
      if (!this.locked || this.touch) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    // a turn of the wheel counts as a key press
    el.addEventListener('wheel', (e) => this.locked && this.pressed.add(e.deltaY > 0 ? 'WheelDown' : 'WheelUp'), { passive: true });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('blur', () => this.down.clear());
    document.addEventListener('pointerlockchange', () => this.setLocked(document.pointerLockElement === this.el));
  }

  private setLocked(on: boolean) {
    this.locked = on;
    if (!on) this.down.clear();
    this.onLockChange(on);
  }

  requestLock() {
    if (this.touch) this.setLocked(true);
    else this.el.requestPointerLock();
  }

  unlock() {
    if (this.touch) this.setLocked(false);
    else if (document.pointerLockElement) document.exitPointerLock();
  }

  /** turn the view, as the mouse would (px) */
  look(dx: number, dy: number) {
    this.mouseDX += dx;
    this.mouseDY += dy;
  }

  /** Also used by the dev console hooks to drive the game without a real keyboard. */
  press(code: string) {
    if (!this.down.has(code)) this.pressed.add(code);
    this.down.add(code);
  }

  release(code: string) {
    this.down.delete(code);
  }

  isDown(code: string) {
    return this.down.has(code);
  }

  wasPressed(code: string) {
    return this.pressed.has(code);
  }

  /** Call after each physics step so "pressed" events are seen exactly once. */
  clearEdges() {
    this.pressed.clear();
  }

  consumeMouse(): [number, number] {
    const d: [number, number] = [this.mouseDX, this.mouseDY];
    this.mouseDX = 0;
    this.mouseDY = 0;
    return d;
  }
}
