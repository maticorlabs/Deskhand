import { EventEmitter } from 'node:events';

/** Announces changes to the interface: { type, ...data }. One faulty listener does not stop the others. */
export class Events {
  #emitter = new EventEmitter().setMaxListeners(100);

  send(type, data = {}) {
    for (const listener of this.#emitter.listeners('event')) {
      try { listener({ type, ...data }); } catch { /* a closed page must not disturb a job */ }
    }
  }

  listen(listener) {
    this.#emitter.on('event', listener);
    return () => this.#emitter.off('event', listener);
  }
}
