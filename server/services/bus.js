import { EventEmitter } from 'node:events';

class Bus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
  }
  publish(topic, payload) {
    this.emit(topic, payload);
  }
}

export const bus = new Bus();