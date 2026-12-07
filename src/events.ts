import { PusheeError } from './errors';

export const MAX_EVENT_PROPERTIES = 20;
export const EVENT_PROPERTY_VALUE_MAX_LENGTH = 256;
export const MAX_EVENT_VALUE = 1_000_000_000;
const NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * Client-side check of the contract's event rules. A 422 rejects the whole batch it is in, so an
 * invalid event must never reach the queue: it would take up to 49 valid events down with it.
 */
export function validateCustomEvent(name: unknown, properties: unknown, value: unknown): void {
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new PusheeError('invalid_event', 'Event names are 1 to 64 characters from A-Z, a-z, 0-9, _ . : -');
  }
  if (name.toLowerCase().startsWith('pushee_')) {
    throw new PusheeError('invalid_event', 'Event names starting with pushee_ are reserved.');
  }
  if (properties !== undefined && properties !== null) {
    if (typeof properties !== 'object' || Array.isArray(properties)) {
      throw new PusheeError('invalid_event', 'Event properties must be a flat object.');
    }
    const keys = Object.keys(properties);
    if (keys.length > MAX_EVENT_PROPERTIES) {
      throw new PusheeError('invalid_event', `At most ${MAX_EVENT_PROPERTIES} properties per event.`);
    }
    for (const key of keys) {
      if (!NAME_PATTERN.test(key)) {
        throw new PusheeError('invalid_event', 'Property keys are 1 to 64 characters from A-Z, a-z, 0-9, _ . : -');
      }
      const v = (properties as Record<string, unknown>)[key];
      if (v === null || typeof v === 'boolean') continue;
      if (typeof v === 'number') {
        if (!Number.isFinite(v)) throw new PusheeError('invalid_event', 'Property values must be finite numbers.');
        continue;
      }
      if (typeof v === 'string') {
        if (v.length > EVENT_PROPERTY_VALUE_MAX_LENGTH) {
          throw new PusheeError('invalid_event', `Property values are at most ${EVENT_PROPERTY_VALUE_MAX_LENGTH} characters.`);
        }
        continue;
      }
      throw new PusheeError('invalid_event', 'Property values are strings, numbers, booleans or null (no nested objects or arrays).');
    }
  }
  if (value !== undefined && value !== null) {
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > MAX_EVENT_VALUE) {
      throw new PusheeError('invalid_event', `The event value must be a finite number between -${MAX_EVENT_VALUE} and ${MAX_EVENT_VALUE}.`);
    }
  }
}
